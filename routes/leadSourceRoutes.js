const express = require('express');
const { z } = require('zod');
const { ROLES } = require('../config/constants');
const leadSourceController = require('../controllers/leadSourceController');
const { authenticate, authorize } = require('../middleware/auth');
const { validate, objectIdSchema } = require('../middleware/validate');

const router = express.Router();

const listSourcesSchema = {
  query: z
    .object({
      isActive: z
        .enum(['true', 'false'])
        .transform((val) => val === 'true')
        .optional(),
    })
    .strict(),
};

const createSourceSchema = {
  body: z
    .object({
      name: z.string().trim().min(2, 'Source name must be at least 2 characters').max(60),
      sortOrder: z.number().int().min(0, 'Sort order must be non-negative').optional(),
      isActive: z.boolean().optional(),
    })
    .strict(),
};

const updateSourceSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2, 'Source name must be at least 2 characters').max(60).optional(),
      sortOrder: z.number().int().min(0, 'Sort order must be non-negative').optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update',
    }),
};

const updateSourceStatusSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      isActive: z.boolean({ required_error: 'isActive boolean is required' }),
    })
    .strict(),
};

router.use(authenticate);

router.get(
  '/',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(listSourcesSchema),
  leadSourceController.listLeadSources
);
router.post(
  '/',
  authorize(ROLES.ADMIN),
  validate(createSourceSchema),
  leadSourceController.createLeadSource
);
router.put(
  '/:id',
  authorize(ROLES.ADMIN),
  validate(updateSourceSchema),
  leadSourceController.updateLeadSource
);
router.patch(
  '/:id/status',
  authorize(ROLES.ADMIN),
  validate(updateSourceStatusSchema),
  leadSourceController.updateLeadSourceStatus
);

module.exports = router;
