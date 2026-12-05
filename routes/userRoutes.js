const express = require('express');
const { z } = require('zod');
const { ROLES, ROLE_LIST } = require('../config/constants');
const userController = require('../controllers/userController');
const { authenticate, authorize } = require('../middleware/auth');
const { validate, objectIdSchema } = require('../middleware/validate');

const router = express.Router();

const phoneSchema = z
  .string()
  .trim()
  .regex(/^[+\d\s()-]{7,20}$/, 'Invalid phone number format')
  .nullable()
  .optional();

const listUsersSchema = {
  query: z
    .object({
      role: z.enum(ROLE_LIST).optional(),
      isActive: z
        .enum(['true', 'false'])
        .transform((val) => val === 'true')
        .optional(),
      search: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

const createUserSchema = {
  body: z
    .object({
      name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
      email: z.string().trim().email('Valid email is required').toLowerCase(),
      phone: phoneSchema,
      password: z
        .string()
        .min(8, 'Password must be at least 8 characters')
        .max(128, 'Password cannot exceed 128 characters'),
      role: z.enum(ROLE_LIST, {
        errorMap: () => ({ message: 'Role must be one of: admin, manager, sales' }),
      }),
    })
    .strict(),
};

const updateUserSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100).optional(),
      email: z.string().trim().email('Valid email is required').toLowerCase().optional(),
      phone: phoneSchema,
      role: z
        .enum(ROLE_LIST, {
          errorMap: () => ({ message: 'Role must be one of: admin, manager, sales' }),
        })
        .optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update',
    }),
};

const updateStatusSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      isActive: z.boolean({ required_error: 'isActive boolean is required' }),
    })
    .strict(),
};

const resetPasswordSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      newPassword: z
        .string()
        .min(8, 'New password must be at least 8 characters')
        .max(128, 'New password cannot exceed 128 characters'),
    })
    .strict(),
};

router.use(authenticate);

router.get(
  '/',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(listUsersSchema),
  userController.listUsers
);
router.post('/', authorize(ROLES.ADMIN), validate(createUserSchema), userController.createUser);
router.put('/:id', authorize(ROLES.ADMIN), validate(updateUserSchema), userController.updateUser);
router.patch(
  '/:id/status',
  authorize(ROLES.ADMIN),
  validate(updateStatusSchema),
  userController.updateUserStatus
);
router.patch(
  '/:id/password',
  authorize(ROLES.ADMIN),
  validate(resetPasswordSchema),
  userController.resetUserPassword
);

module.exports = router;
