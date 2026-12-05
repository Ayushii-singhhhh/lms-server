const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const env = require('../config/env');
const User = require('../models/User');
const { AppError } = require('./errorHandler');

/**
 * Verify JWT, load fresh user from DB, and enforce isActive + tokenVersion.
 */
async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new AppError(401, 'Authentication token is required'));
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return next(new AppError(401, 'Authentication token is required'));
    }

    const payload = jwt.verify(token, env.jwtSecret);
    if (!payload || !payload.sub || !mongoose.isValidObjectId(payload.sub)) {
      return next(new AppError(401, 'Invalid authentication token'));
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      return next(new AppError(401, 'Invalid or expired token'));
    }

    if (!user.isActive) {
      return next(new AppError(403, 'Account is deactivated. Please contact an administrator.'));
    }

    if (typeof payload.tokenVersion !== 'number' || user.tokenVersion !== payload.tokenVersion) {
      return next(new AppError(401, 'Session expired. Please log in again.'));
    }

    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}

/**
 * Enforce role-based access control using fresh req.user.role from DB.
 * @param {...string} allowedRoles
 */
function authorize(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'Access denied: insufficient permissions'));
    }

    return next();
  };
}

module.exports = {
  authenticate,
  authorize,
};
