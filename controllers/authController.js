const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { BCRYPT_SALT_ROUNDS } = require('../config/constants');
const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeUser } = require('../utils/response');

async function login(req, res, next) {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email }).select('+passwordHash');
    if (!user) {
      return next(new AppError(401, 'Invalid email or password'));
    }

    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      return next(new AppError(401, 'Invalid email or password'));
    }

    // Only reveal deactivation status after verifying the correct password
    if (!user.isActive) {
      return next(new AppError(403, 'Account is deactivated. Please contact an administrator.'));
    }

    const token = jwt.sign(
      {
        sub: String(user._id),
        role: user.role,
        tokenVersion: user.tokenVersion,
      },
      env.jwtSecret,
      { expiresIn: env.jwtExpiresIn }
    );

    return sendResponse(res, 200, true, 'Login successful', {
      token,
      user: sanitizeUser(user),
    });
  } catch (error) {
    return next(error);
  }
}

async function me(req, res, next) {
  try {
    return sendResponse(res, 200, true, 'User profile fetched successfully', {
      user: sanitizeUser(req.user),
    });
  } catch (error) {
    return next(error);
  }
}

async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body;

    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!user) {
      return next(new AppError(404, 'User not found'));
    }

    const isCurrentValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isCurrentValid) {
      return next(new AppError(401, 'Current password is incorrect'));
    }

    if (currentPassword === newPassword) {
      return next(new AppError(400, 'New password must be different from current password'));
    }

    user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
    user.tokenVersion += 1;
    await user.save();

    return sendResponse(res, 200, true, 'Password changed successfully', null);
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  login,
  me,
  changePassword,
};
