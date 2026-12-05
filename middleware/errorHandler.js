const { sendResponse } = require('../utils/response');

class AppError extends Error {
  constructor(statusCode, message, data = null) {
    super(message);
    this.statusCode = statusCode;
    this.data = data;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

function notFoundHandler(req, _res, next) {
  next(new AppError(404, `Route not found: ${req.originalUrl}`));
}

function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return sendResponse(res, err.statusCode, false, err.message, err.data);
  }

  // Invalid MongoDB ObjectId
  if (err && err.name === 'CastError') {
    return sendResponse(res, 400, false, `Invalid ${err.path || 'ID'} format`, null);
  }

  // Duplicate key error (e.g., unique email)
  if (err && err.code === 11000) {
    const duplicateField = err.keyPattern ? Object.keys(err.keyPattern)[0] : 'field';
    const message =
      duplicateField === 'email'
        ? 'A user with this email already exists'
        : `Duplicate value for ${duplicateField}`;
    return sendResponse(res, 409, false, message, null);
  }

  // Mongoose validation error
  if (err && err.name === 'ValidationError') {
    const errors = Object.values(err.errors || {}).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    return sendResponse(res, 400, false, 'Validation failed', { errors });
  }

  // JWT errors
  if (err && (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError')) {
    return sendResponse(res, 401, false, 'Invalid or expired token', null);
  }

  // Malformed JSON body
  if (err && err.type === 'entity.parse.failed') {
    return sendResponse(res, 400, false, 'Invalid JSON payload', null);
  }

  // CORS origin rejection
  if (err && err.message === 'Not allowed by CORS') {
    return sendResponse(res, 403, false, 'CORS policy: Origin not allowed', null);
  }

  console.error('Unhandled error:', err);
  return sendResponse(res, 500, false, 'Internal server error', null);
}

module.exports = {
  AppError,
  notFoundHandler,
  errorHandler,
};
