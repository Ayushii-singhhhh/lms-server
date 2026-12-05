const express = require('express');
const { z } = require('zod');
const {
  ROLES,
  FOLLOW_UP_STATUS_LIST,
  FOLLOW_UP_TYPE_LIST,
  FOLLOW_UP_STATUSES,
} = require('../config/constants');
const followUpController = require('../controllers/followUpController');
const { authenticate, authorize } = require('../middleware/auth');
const { validate, objectIdSchema } = require('../middleware/validate');

const router = express.Router();

const WHEN_OPTIONS = ['overdue', 'today', 'tomorrow', 'next7days', 'all'];

const isoDateTimeWithOffset = z
  .string({ required_error: 'dueAt is required' })
  .trim()
  .datetime({ offset: true, message: 'dueAt must be a valid ISO datetime with timezone offset' });

const listGlobalFollowUpsSchema = {
  query: z
    .object({
      status: z.enum(FOLLOW_UP_STATUS_LIST).default(FOLLOW_UP_STATUSES.PENDING),
      when: z.enum(WHEN_OPTIONS).default('all'),
      assignedTo: z.union([z.literal('unassigned'), objectIdSchema]).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

const followUpIdParamSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
};

const updateFollowUpSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      dueAt: isoDateTimeWithOffset.optional(),
      type: z.enum(FOLLOW_UP_TYPE_LIST).optional(),
      note: z.string().trim().max(500, 'Note cannot exceed 500 characters').nullable().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update',
    }),
};

const completeFollowUpSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      outcome: z
        .string()
        .trim()
        .max(500, 'Outcome cannot exceed 500 characters')
        .nullable()
        .optional(),
    })
    .strict(),
};

router.use(authenticate);

router.get(
  '/summary',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  followUpController.getFollowUpSummary
);
router.get(
  '/',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(listGlobalFollowUpsSchema),
  followUpController.listGlobalFollowUps
);
router.patch(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(updateFollowUpSchema),
  followUpController.updateFollowUp
);
router.patch(
  '/:id/complete',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(completeFollowUpSchema),
  followUpController.completeFollowUp
);
router.patch(
  '/:id/cancel',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(followUpIdParamSchema),
  followUpController.cancelFollowUp
);

module.exports = router;
