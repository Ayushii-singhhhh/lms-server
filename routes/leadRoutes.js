const express = require('express');
const { z } = require('zod');
const {
  ROLES,
  CREATED_VIA_LIST,
  FOLLOW_UP_TYPE_LIST,
  FOLLOW_UP_STATUS_LIST,
} = require('../config/constants');
const leadController = require('../controllers/leadController');
const leadImportExportController = require('../controllers/leadImportExportController');
const leadActivityController = require('../controllers/leadActivityController');
const followUpController = require('../controllers/followUpController');
const { authenticate, authorize } = require('../middleware/auth');
const { validate, objectIdSchema } = require('../middleware/validate');
const { importRateLimiter, exportRateLimiter } = require('../middleware/rateLimiter');

const router = express.Router();

const phoneSchema = z
  .string({ required_error: 'Phone number is required' })
  .trim()
  .refine(
    (val) => {
      const digits = val.replace(/\D/g, '');
      return digits.length >= 10 && digits.length <= 15;
    },
    { message: 'Phone number must contain between 10 and 15 digits' }
  );

const optionalEmailSchema = z
  .string()
  .trim()
  .email('Valid email is required')
  .toLowerCase()
  .nullable()
  .optional();

const touchObjectSchema = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .nullable()
  .optional();

const SORT_FIELDS = ['createdAt', 'updatedAt', 'name', 'stageChangedAt'];
const SORT_ORDERS = ['asc', 'desc'];

const dateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
  .refine(
    (val) => {
      const [y, m, d] = val.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return (
        dt.getUTCFullYear() === y &&
        dt.getUTCMonth() + 1 === m &&
        dt.getUTCDate() === d
      );
    },
    { message: 'Invalid calendar date' }
  );

const listLeadsSchema = {
  query: z
    .object({
      search: z.string().trim().max(100).optional(),
      source: objectIdSchema.optional(),
      stage: objectIdSchema.optional(),
      assignedTo: z.union([z.literal('unassigned'), objectIdSchema]).optional(),
      createdVia: z.enum(CREATED_VIA_LIST).optional(),
      createdFrom: dateOnlySchema.optional(),
      createdTo: dateOnlySchema.optional(),
      sort: z.enum(SORT_FIELDS).default('createdAt'),
      order: z.enum(SORT_ORDERS).default('desc'),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(10),
    })
    .strict(),
};

const leadsBoardSchema = {
  query: z
    .object({
      search: z.string().trim().max(100).optional(),
      source: objectIdSchema.optional(),
      assignedTo: z.union([z.literal('unassigned'), objectIdSchema]).optional(),
      createdVia: z.enum(CREATED_VIA_LIST).optional(),
      createdFrom: dateOnlySchema.optional(),
      createdTo: dateOnlySchema.optional(),
      perStage: z.coerce.number().int().min(1).max(50).default(20),
      stage: objectIdSchema.optional(),
      page: z.coerce.number().int().min(1).optional(),
    })
    .strict(),
};

const leadIdParamSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
};

const createLeadSchema = {
  body: z
    .object({
      name: z.string().trim().min(2, 'Lead name must be at least 2 characters').max(100),
      phone: phoneSchema,
      email: optionalEmailSchema,
      company: z.string().trim().max(120).nullable().optional(),
      city: z.string().trim().max(80).nullable().optional(),
      notes: z.string().trim().max(1000).nullable().optional(),
      source: objectIdSchema,
      stage: objectIdSchema.optional(),
      assignedTo: objectIdSchema.nullable().optional(),
      utmSource: z.string().trim().max(150).nullable().optional(),
      utmMedium: z.string().trim().max(150).nullable().optional(),
      utmCampaign: z.string().trim().max(150).nullable().optional(),
      utmContent: z.string().trim().max(150).nullable().optional(),
      referrer: z.string().trim().max(500).nullable().optional(),
      landingPage: z.string().trim().max(500).nullable().optional(),
      referredBy: z.string().trim().max(150).nullable().optional(),
      createdVia: z.enum(CREATED_VIA_LIST).optional(),
      firstTouch: touchObjectSchema,
      lastTouch: touchObjectSchema,
    })
    .strict(),
};

const updateLeadSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      name: z.string().trim().min(2, 'Lead name must be at least 2 characters').max(100).optional(),
      phone: phoneSchema.optional(),
      email: optionalEmailSchema,
      company: z.string().trim().max(120).nullable().optional(),
      city: z.string().trim().max(80).nullable().optional(),
      notes: z.string().trim().max(1000).nullable().optional(),
      referredBy: z.string().trim().max(150).nullable().optional(),
    })
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided for update',
    }),
};

const updateLeadStageSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      stage: objectIdSchema,
    })
    .strict(),
};

const assignLeadSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      assignedTo: objectIdSchema.nullable(),
    })
    .strict(),
};

const bulkAssignLeadsSchema = {
  body: z
    .object({
      leadIds: z
        .array(objectIdSchema)
        .min(1, 'leadIds must contain at least 1 lead ID')
        .max(100, 'Cannot bulk-assign more than 100 leads at once'),
      assignedTo: objectIdSchema.nullable(),
    })
    .strict(),
};

const addLeadNoteSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      text: z
        .string({ required_error: 'Note text is required' })
        .trim()
        .min(1, 'Note text cannot be empty')
        .max(2000, 'Note text cannot exceed 2000 characters'),
    })
    .strict(),
};

const getTimelineSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

const deleteNoteSchema = {
  params: z.object({ id: objectIdSchema, noteId: objectIdSchema }).strict(),
};

const createLeadFollowUpSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  body: z
    .object({
      dueAt: z
        .string({ required_error: 'dueAt is required' })
        .trim()
        .datetime({ offset: true, message: 'dueAt must be a valid ISO datetime with timezone offset' }),
      type: z.enum(FOLLOW_UP_TYPE_LIST).optional(),
      note: z.string().trim().max(500, 'Note cannot exceed 500 characters').nullable().optional(),
    })
    .strict(),
};

const listLeadFollowUpsSchema = {
  params: z.object({ id: objectIdSchema }).strict(),
  query: z
    .object({
      status: z.enum(FOLLOW_UP_STATUS_LIST).optional(),
    })
    .strict(),
};

const importCellString = z.string().nullable().optional();

const importRowSchema = z
  .object({
    name: importCellString,
    phone: importCellString,
    email: importCellString,
    company: importCellString,
    city: importCellString,
    notes: importCellString,
    source: importCellString,
    stage: importCellString,
    assignedToEmail: importCellString,
    referredBy: importCellString,
  })
  .strict();

const importLeadsSchema = {
  body: z
    .object({
      rows: z
        .array(importRowSchema)
        .min(1, 'At least 1 row is required')
        .max(2000, 'Cannot import more than 2000 rows at once'),
      defaultSourceId: objectIdSchema.nullable().optional(),
      dryRun: z.boolean(),
    })
    .strict(),
};

const listImportBatchesSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

const undoImportBatchSchema = {
  params: z.object({ batchId: objectIdSchema }).strict(),
};

const exportLeadsSchema = {
  query: z
    .object({
      search: z.string().trim().max(100).optional(),
      source: objectIdSchema.optional(),
      stage: objectIdSchema.optional(),
      assignedTo: z.union([z.literal('unassigned'), objectIdSchema]).optional(),
      createdVia: z.enum(CREATED_VIA_LIST).optional(),
      createdFrom: dateOnlySchema.optional(),
      createdTo: dateOnlySchema.optional(),
    })
    .strict(),
};

router.use(authenticate);

router.get(
  '/',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(listLeadsSchema),
  leadController.listLeads
);
router.post(
  '/',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(createLeadSchema),
  leadController.createLead
);
router.post(
  '/bulk-assign',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(bulkAssignLeadsSchema),
  leadController.bulkAssignLeads
);
router.get(
  '/board',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(leadsBoardSchema),
  leadController.getLeadsBoard
);
router.get(
  '/import/template',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  leadImportExportController.getImportTemplate
);
router.post(
  '/import',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  importRateLimiter,
  validate(importLeadsSchema),
  leadImportExportController.importLeads
);
router.get(
  '/imports',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(listImportBatchesSchema),
  leadImportExportController.listImportBatches
);
router.post(
  '/imports/:batchId/undo',
  authorize(ROLES.ADMIN),
  validate(undoImportBatchSchema),
  leadImportExportController.undoImportBatch
);
router.get(
  '/export',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  exportRateLimiter,
  validate(exportLeadsSchema),
  leadImportExportController.exportLeads
);
router.get(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(leadIdParamSchema),
  leadController.getLeadById
);
router.put(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(updateLeadSchema),
  leadController.updateLead
);
router.patch(
  '/:id/stage',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(updateLeadStageSchema),
  leadController.updateLeadStage
);
router.patch(
  '/:id/assign',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(assignLeadSchema),
  leadController.assignLead
);
router.delete(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(leadIdParamSchema),
  leadController.softDeleteLead
);
router.post(
  '/:id/notes',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(addLeadNoteSchema),
  leadActivityController.addLeadNote
);
router.get(
  '/:id/timeline',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(getTimelineSchema),
  leadActivityController.getLeadTimeline
);
router.delete(
  '/:id/notes/:noteId',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(deleteNoteSchema),
  leadActivityController.deleteLeadNote
);
router.post(
  '/:id/follow-ups',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(createLeadFollowUpSchema),
  followUpController.createLeadFollowUp
);
router.get(
  '/:id/follow-ups',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(listLeadFollowUpsSchema),
  followUpController.listLeadFollowUps
);

module.exports = router;
