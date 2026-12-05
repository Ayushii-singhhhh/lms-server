const express = require('express');
const { z } = require('zod');
const { ROLES } = require('../config/constants');
const reportController = require('../controllers/reportController');
const { authenticate, authorize } = require('../middleware/auth');
const { validate, objectIdSchema } = require('../middleware/validate');

const router = express.Router();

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

const commonQueryShape = {
  createdFrom: dateOnlySchema.optional(),
  createdTo: dateOnlySchema.optional(),
  source: objectIdSchema.optional(),
  assignedTo: objectIdSchema.optional(),
};

const commonReportSchema = {
  query: z.object(commonQueryShape).strict(),
};

const trendReportSchema = {
  query: z
    .object({
      ...commonQueryShape,
      granularity: z.enum(['day', 'week']).default('day'),
    })
    .strict(),
};

router.use(authenticate);

router.get(
  '/overview',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(commonReportSchema),
  reportController.getOverviewReport
);
router.get(
  '/by-source',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(commonReportSchema),
  reportController.getBySourceReport
);
router.get(
  '/by-stage',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(commonReportSchema),
  reportController.getByStageReport
);
router.get(
  '/by-user',
  authorize(ROLES.ADMIN, ROLES.MANAGER),
  validate(commonReportSchema),
  reportController.getByUserReport
);
router.get(
  '/trend',
  authorize(ROLES.ADMIN, ROLES.MANAGER, ROLES.SALES),
  validate(trendReportSchema),
  reportController.getTrendReport
);

module.exports = router;
