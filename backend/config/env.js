'use strict';

const path = require('path');
const dotenv = require('dotenv');

// Load backend/.env first, then fallback to project root .env
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

function toInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).toLowerCase() === 'true' || value === '1';
}

const isProd = process.env.NODE_ENV === 'production';
const dbHost = process.env.DB_HOST || '127.0.0.1';
const isLocalDbHost = ['127.0.0.1', 'localhost', '::1'].includes(dbHost.trim().toLowerCase());
const isTidbHost = dbHost.trim().toLowerCase().endsWith('.tidbcloud.com');
const dbSslEnabled = toBool(process.env.DB_SSL, isTidbHost);
const defaultCaPath = path.resolve(__dirname, '..', 'certs', 'ca.pem');
const rawCaPath = (process.env.DB_CA_PATH || '').trim();
const resolvedCaPath = rawCaPath
  ? (path.isAbsolute(rawCaPath) ? rawCaPath : path.resolve(__dirname, '..', '..', rawCaPath))
  : defaultCaPath;

const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  port: toInt(process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',
  corsOrigin: process.env.CORS_ORIGIN || '*',

  db: {
    host: dbHost,
    port: toInt(process.env.DB_PORT, 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'krikbuzz_live',
    connectionLimit: toInt(process.env.DB_CONNECTION_LIMIT, 15),
    ssl: {
      enabled: dbSslEnabled,
      caPath: resolvedCaPath,
      rejectUnauthorized: toBool(process.env.DB_SSL_REJECT_UNAUTHORIZED, true),
    },
    // Safe default: only enabled automatically for non-production loopback hosts without TLS.
    allowPublicKeyRetrieval: toBool(
      process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL,
      !isProd && isLocalDbHost && !dbSslEnabled
    ),
  },

  jwt: {
    secret: process.env.JWT_SECRET || 'dev-only-change-me-krikbuzz-live-jwt-secret-key',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  },

  admin: {
    name: process.env.ADMIN_NAME || 'Match Admin',
    email: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD || '',
  },

  openrouter: {
    apiKey: (process.env.OPENROUTER_API_KEY || '').trim(),
    model: (process.env.OPENROUTER_MODEL || 'openrouter/free').trim(),
    baseUrl: (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').trim().replace(/\/+$/, ''),
    timeoutMs: toInt(process.env.OPENROUTER_TIMEOUT_MS, 10000),
    commentaryMinIntervalMs: Math.max(1000, toInt(process.env.OPENROUTER_COMMENTARY_MIN_INTERVAL_MS, 15000)),
    cooldownMs: Math.max(1000, toInt(process.env.OPENROUTER_COOLDOWN_MS, 60000)),
    siteUrl: (process.env.OPENROUTER_SITE_URL || '').trim(),
    appName: (process.env.OPENROUTER_APP_NAME || 'Krikbuzz Live').trim(),
  },

  gemini: {
    apiKey: (process.env.GEMINI_API_KEY || '').trim(),
    model: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    timeoutMs: toInt(process.env.GEMINI_TIMEOUT_MS, 8000),
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
  },

  moderation: {
    failClosed: toBool(process.env.MODERATION_FAIL_CLOSED, false),
  },

  simulator: {
    matchId: process.env.DEMO_MATCH_ID || 'demo',
    ballIntervalMs: Math.max(1000, toInt(process.env.DEMO_BALL_INTERVAL_MS, 3000)),
    oversPerInnings: Math.max(1, Math.min(50, toInt(process.env.DEMO_OVERS_PER_INNINGS, 5))),
    inningsBreakMs: Math.max(1000, toInt(process.env.DEMO_INNINGS_BREAK_MS, 6000)),
    matchResetMs: Math.max(1000, toInt(process.env.DEMO_MATCH_RESET_MS, 8000)),
    autoStart: toBool(process.env.AUTO_START_SIMULATOR, true),
  },
};

if (config.isProd && config.jwt.secret.startsWith('dev-only-')) {
  throw new Error('JWT_SECRET must be set to a strong secret in production.');
}

module.exports = config;
