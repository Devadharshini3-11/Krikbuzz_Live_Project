'use strict';

class AppError extends Error {
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

function notFoundHandler(req, res) {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
    code: 'NOT_FOUND',
  });
}

function errorHandler(err, req, res, _next) {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'Invalid JSON request body.',
      code: 'INVALID_JSON',
    });
  }

  // MySQL duplicate entry safety net
  if (err && err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({
      error: 'A record with these unique details already exists.',
      code: 'DUPLICATE_ENTRY',
    });
  }

  const statusCode = err instanceof AppError ? err.statusCode : (err.statusCode || 500);
  const code = err instanceof AppError ? err.code : (err.code || 'INTERNAL_ERROR');
  const message = statusCode >= 500 && process.env.NODE_ENV === 'production'
    ? 'An unexpected internal error occurred.'
    : (err.message || 'Internal server error.');

  if (statusCode >= 500) {
    console.error(`[ERROR] ${req.method} ${req.originalUrl}:`, err);
  }

  const payload = { error: message, code };
  if (err instanceof AppError && err.details) {
    payload.details = err.details;
  }

  res.status(statusCode).json(payload);
}

module.exports = {
  AppError,
  notFoundHandler,
  errorHandler,
};
