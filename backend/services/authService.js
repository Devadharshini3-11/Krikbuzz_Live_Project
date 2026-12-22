'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const config = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

const BCRYPT_ROUNDS = 10;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

function formatUserResponse(user) {
  return {
    id: Number(user.id),
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function validateSignupInput({ name, email, password }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanPassword = typeof password === 'string' ? password : '';

  if (cleanName.length < 2 || cleanName.length > 80) {
    throw new AppError('Name must be between 2 and 80 characters.', 400, 'VALIDATION_ERROR');
  }
  if (!EMAIL_REGEX.test(cleanEmail) || cleanEmail.length > 255) {
    throw new AppError('Please provide a valid email address.', 400, 'VALIDATION_ERROR');
  }
  if (cleanPassword.length < 6 || cleanPassword.length > 128) {
    throw new AppError('Password must be between 6 and 128 characters.', 400, 'VALIDATION_ERROR');
  }

  return { name: cleanName, email: cleanEmail, password: cleanPassword };
}

function validateLoginInput({ email, password }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanPassword = typeof password === 'string' ? password : '';

  if (!EMAIL_REGEX.test(cleanEmail)) {
    throw new AppError('Please provide a valid email address.', 400, 'VALIDATION_ERROR');
  }
  if (!cleanPassword) {
    throw new AppError('Password is required.', 400, 'VALIDATION_ERROR');
  }

  return { email: cleanEmail, password: cleanPassword };
}

async function signup(input) {
  const { name, email, password } = validateSignupInput(input || {});

  const existing = await db.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  if (existing.length > 0) {
    throw new AppError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  // SECURITY: Always force 'fan' role on public signup. Never trust client-supplied role.
  const result = await db.query(
    'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
    [name, email, passwordHash, 'fan']
  );

  const user = formatUserResponse({
    id: result.insertId,
    name,
    email,
    role: 'fan',
  });

  const token = signToken(user);
  return { token, user };
}

async function login(input) {
  const { email, password } = validateLoginInput(input || {});

  const rows = await db.query(
    'SELECT id, name, email, password_hash, role FROM users WHERE email = ? LIMIT 1',
    [email]
  );

  if (rows.length === 0) {
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  const record = rows[0];
  const isMatch = await bcrypt.compare(password, record.password_hash);
  if (!isMatch) {
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  const user = formatUserResponse(record);
  const token = signToken(user);
  return { token, user };
}

async function getUserProfile(userId) {
  const rows = await db.query(
    'SELECT id, name, email, role, created_at FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (rows.length === 0) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }

  const user = rows[0];
  const statsRows = await db.query(
    `SELECT
       COUNT(*) AS total_predictions,
       COALESCE(SUM(CASE WHEN status = 'scored' AND points = 10 THEN 1 ELSE 0 END), 0) AS exact_predictions,
       COALESCE(SUM(CASE WHEN status = 'scored' THEN points ELSE 0 END), 0) AS total_points
     FROM predictions
     WHERE user_id = ?`,
    [userId]
  );
  const stats = statsRows[0] || {};

  return {
    id: Number(user.id),
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.created_at,
    stats: {
      totalPredictions: Number(stats.total_predictions || 0),
      exactPredictions: Number(stats.exact_predictions || 0),
      totalPoints: Number(stats.total_points || 0),
    },
  };
}

/**
 * Environment-driven admin bootstrap.
 * Never hardcodes passwords; only runs when ADMIN_EMAIL and ADMIN_PASSWORD are provided.
 */
async function bootstrapAdmin() {
  const { name, email, password } = config.admin;
  if (!email || !password) {
    return null;
  }

  if (!EMAIL_REGEX.test(email)) {
    console.warn('[auth] Skipping admin bootstrap: ADMIN_EMAIL is invalid.');
    return null;
  }

  const existing = await db.query(
    'SELECT id, name, email, role FROM users WHERE email = ? LIMIT 1',
    [email]
  );

  if (existing.length > 0) {
    const record = existing[0];
    if (record.role !== 'admin') {
      await db.query('UPDATE users SET role = ? WHERE id = ?', ['admin', record.id]);
    }
    return formatUserResponse({ ...record, role: 'admin' });
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const result = await db.query(
    'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
    [name || 'Match Admin', email, passwordHash, 'admin']
  );

  return formatUserResponse({
    id: result.insertId,
    name: name || 'Match Admin',
    email,
    role: 'admin',
  });
}

module.exports = {
  signup,
  login,
  getUserProfile,
  bootstrapAdmin,
  signToken,
};
