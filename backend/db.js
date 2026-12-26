'use strict';

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('./config/env');

let pool = null;

function buildSslConfig() {
  if (!config.db.ssl || !config.db.ssl.enabled) {
    return undefined;
  }

  const caPath = config.db.ssl.caPath;
  if (!fs.existsSync(caPath)) {
    throw new Error(
      `DB_SSL is enabled, but CA certificate file was not found at: ${caPath}. ` +
      'Provide a valid path via DB_CA_PATH (e.g., backend/certs/ca.pem).'
    );
  }

  return {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: config.db.ssl.rejectUnauthorized,
    ca: fs.readFileSync(caPath, 'utf8'),
  };
}

function getBaseConnectionConfig() {
  const ssl = buildSslConfig();
  const base = {
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
  };

  if (ssl) {
    base.ssl = ssl;
  } else {
    // Non-TLS fallback limited by default to non-production local loopback dev (see config/env.js).
    base.allowPublicKeyRetrieval = config.db.allowPublicKeyRetrieval;
  }

  return base;
}

function createPool() {
  if (!pool) {
    pool = mysql.createPool({
      ...getBaseConnectionConfig(),
      database: config.db.database,
      waitForConnections: true,
      connectionLimit: config.db.connectionLimit,
      queueLimit: 0,
      timezone: 'Z',
      dateStrings: false,
      multipleStatements: false,
    });
  }
  return pool;
}

function getPool() {
  return createPool();
}

async function query(sql, params = []) {
  const [rows] = await getPool().execute(sql, params);
  return rows;
}

async function withTransaction(callback) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await callback(connection);
    await connection.commit();
    return result;
  } catch (err) {
    try {
      await connection.rollback();
    } catch (_rollbackErr) {
      // ignore secondary rollback failure
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function ensureDatabaseExists() {
  const adminConn = await mysql.createConnection({
    ...getBaseConnectionConfig(),
    multipleStatements: true,
  });

  try {
    const dbName = config.db.database.replace(/[^a-zA-Z0-9_]/g, '');
    await adminConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
    );
    await adminConn.query(`USE \`${dbName}\`;`);

    const schemaPath = path.resolve(__dirname, '..', 'database', 'schema.sql');
    const seedPath = path.resolve(__dirname, '..', 'database', 'seed.sql');

    const schemaSql = fs.readFileSync(schemaPath, 'utf8')
      .replace(/CREATE DATABASE[\s\S]*?;/gi, '')
      .replace(/USE\s+`?krikbuzz_live`?\s*;/gi, '');

    await adminConn.query(schemaSql);

    const seedSql = fs.readFileSync(seedPath, 'utf8')
      .replace(/USE\s+`?krikbuzz_live`?\s*;/gi, '');

    await adminConn.query(seedSql);

    // Ensure configured overs_limit matches demo match if match has not been changed
    await adminConn.execute(
      'UPDATE matches SET overs_limit = ? WHERE id = ?',
      [config.simulator.oversPerInnings, config.simulator.matchId]
    );
  } finally {
    await adminConn.end();
  }
}

async function ping() {
  const [rows] = await getPool().query('SELECT 1 AS ok');
  return rows && rows[0] && rows[0].ok === 1;
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = {
  getPool,
  query,
  withTransaction,
  ensureDatabaseExists,
  ping,
  closePool,
};
