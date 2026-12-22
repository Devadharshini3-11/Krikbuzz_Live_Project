'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config/env');
const { AppError } = require('./errorHandler');

function extractToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

function verifyTokenString(token) {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, config.jwt.secret);
    return {
      id: decoded.sub,
      name: decoded.name,
      email: decoded.email,
      role: decoded.role,
    };
  } catch (_err) {
    return null;
  }
}

function authenticate(req, _res, next) {
  const token = extractToken(req);
  if (!token) {
    return next(new AppError('Authentication required. Please log in.', 401, 'AUTH_REQUIRED'));
  }

  const user = verifyTokenString(token);
  if (!user) {
    return next(new AppError('Invalid or expired authentication token.', 401, 'INVALID_TOKEN'));
  }

  req.user = user;
  return next();
}

function optionalAuth(req, _res, next) {
  const token = extractToken(req);
  if (token) {
    req.user = verifyTokenString(token);
  }
  return next();
}

function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401, 'AUTH_REQUIRED'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError('Forbidden. Admin privileges are required for this action.', 403, 'FORBIDDEN')
      );
    }
    return next();
  };
}

module.exports = {
  authenticate,
  optionalAuth,
  requireRole,
  verifyTokenString,
};
