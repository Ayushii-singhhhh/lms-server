const express = require('express');
const { z } = require('zod');
const { ROLES, STAGE_TYPE_LIST } = require('../config/constants');
const leadStageController = require('../controllers/leadStageController');
const { authenticate, authorize } = require('../middleware/auth');
const { validate, objectIdSchema } = require('../middleware/validate');

const router = express.Router();

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a valid 6-digit hex code (e.g. #3B82F6)');

const listStagesSchema = {
  query: z
    .object({
      isActive: z
        .enum(['true', 'false'])
        .transform((val) => val === 'true')
        .optional(),
      type: z.enum(STAGE_TYPE_LIST).optional(),
    })
    .strict(),
};

const createStageSchema = {
  body: z
    .object({
      name: z.string().trim().min(2, 'Stage name must be at least 2 characters').max(60),
      sortOrder: z.number().int().min(0, 'Sort order must be non-negative').optional(),
      color: hexColorSchema.optional(),
      type: z
        .enum(STAGE_TYPE_LIST, {
          errorMap: () => ({ message: 'Stage type must be one of: open, won, lost' }),
        })
        .optional(),
      isActive: z.boolean().optional(),
      isDefault: z.boolean().optional(),
    })
    .strict(),
};

const updateStageSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2, 'Stage name must be at least 2 characters').max(60).optional(),
      sortOrder: z.number().int().min(0, 'Sort order must be non-negative').optional(),
      color: hexColorSchema.optional(),
      type: z
        .enum(STAGE_TYPE_LIST, {
          errorMap: () => ({ message: 'Stage type must be one of: open, won, lost' }),
        })
        .optional(),
      isDefault: z.boolean().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update',
    }),
};

const updateStageStatusSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      isActive: z.boolean({ required_error: 'isActive boolean is required' }),
    })
    .strict(),
};

const reorderStagesSchema = {
  body: z
    .object({
      orderedIds: z
        .array(objectIdSchema)
        .min(1, 'orderedIds must be a non-empty array of stage IDs'),
    })
    .strict(),
};

router.use(authenticate);

router.get(
  '/',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(listStagesSchema),
  leadStageController.listLeadStages
);
router.post(
  '/',
  authorize(ROLES.ADMIN),
  validate(createStageSchema),
  leadStageController.createLeadStage
);
router.patch(
  '/reorder',
  authorize(ROLES.ADMIN),
  validate(reorderStagesSchema),
  leadStageController.reorderLeadStages
);
router.put(
  '/:id',
  authorize(ROLES.ADMIN),
  validate(updateStageSchema),
  leadStageController.updateLeadStage
);
router.patch(
  '/:id/status',
  authorize(ROLES.ADMIN),
  validate(updateStageStatusSchema),
  leadStageController.updateLeadStageStatus
);

module.exports = router;
