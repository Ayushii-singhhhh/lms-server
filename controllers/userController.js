const bcrypt = require('bcrypt');
const { BCRYPT_SALT_ROUNDS } = require('../config/constants');
const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeUser } = require('../utils/response');

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function listUsers(req, res, next) {
  try {
    const { role, isActive, search, page, limit } = req.query;

    const filter = {};
    if (role) {
      filter.role = role;
    }
    if (typeof isActive === 'boolean') {
      filter.isActive = isActive;
    }
    if (search) {
      const safePattern = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: safePattern }, { email: safePattern }];
    }

    const skip = (page - 1) * limit;

    const [users, total] = await Promise.all([
      User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      User.countDocuments(filter),
    ]);

    return sendResponse(res, 200, true, 'Users fetched successfully', {
      users: users.map(sanitizeUser),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function createUser(req, res, next) {
  try {
    const { name, email, phone, password, role } = req.body;

    const existing = await User.findOne({ email });
    if (existing) {
      return next(new AppError(409, 'A user with this email already exists'));
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

    const user = await User.create({
      name,
      email,
      phone: phone ?? null,
      passwordHash,
      role,
      isActive: true,
    });

    return sendResponse(res, 201, true, 'User created successfully', {
      user: sanitizeUser(user),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateUser(req, res, next) {
  try {
    const { id } = req.params;
    const { name, email, phone, role } = req.body;

    const user = await User.findById(id);
    if (!user) {
      return next(new AppError(404, 'User not found'));
    }

    if (String(req.user._id) === String(user._id) && role !== undefined && role !== user.role) {
      return next(new AppError(403, 'Admin cannot change their own role'));
    }

    if (email !== undefined && email !== user.email) {
      const duplicate = await User.findOne({ email, _id: { $ne: user._id } });
      if (duplicate) {
        return next(new AppError(409, 'A user with this email already exists'));
      }
      user.email = email;
    }

    if (name !== undefined) user.name = name;
    if (phone !== undefined) user.phone = phone;
    if (role !== undefined) user.role = role;

    await user.save();

    return sendResponse(res, 200, true, 'User updated successfully', {
      user: sanitizeUser(user),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateUserStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    const user = await User.findById(id);
    if (!user) {
      return next(new AppError(404, 'User not found'));
    }

    if (String(req.user._id) === String(user._id) && isActive === false) {
      return next(new AppError(403, 'Admin cannot deactivate themselves'));
    }

    user.isActive = isActive;
    if (!isActive) {
      user.tokenVersion += 1;
    }
    await user.save();

    return sendResponse(
      res,
      200,
      true,
      `User ${isActive ? 'activated' : 'deactivated'} successfully`,
      { user: sanitizeUser(user) }
    );
  } catch (error) {
    return next(error);
  }
}

async function resetUserPassword(req, res, next) {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;

    const user = await User.findById(id).select('+passwordHash');
    if (!user) {
      return next(new AppError(404, 'User not found'));
    }

    user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
    user.tokenVersion += 1;
    await user.save();

    return sendResponse(res, 200, true, 'User password reset successfully', {
      user: sanitizeUser(user),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listUsers,
  createUser,
  updateUser,
  updateUserStatus,
  resetUserPassword,
};
