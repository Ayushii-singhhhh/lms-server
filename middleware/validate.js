const mongoose = require('mongoose');
const { z } = require('zod');
const { sendResponse } = require('../utils/response');

const objectIdSchema = z
  .string({ required_error: 'ID is required', invalid_type_error: 'ID must be a string' })
  .trim()
  .refine((val) => mongoose.isValidObjectId(val), {
    message: 'Invalid user ID format',
  });

/**
 * Validate request body, params, and query with Zod schemas.
 * Rejects unexpected types (preventing NoSQL operator injection).
 * @param {{ body?: z.ZodTypeAny, params?: z.ZodTypeAny, query?: z.ZodTypeAny }} schemas
 */
function validate(schemas) {
  return (req, res, next) => {
    const errors = [];

    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);
      if (!result.success) {
        for (const issue of result.error.issues) {
          errors.push({
            location: part,
            field: issue.path.join('.') || part,
            message: issue.message,
          });
        }
      } else {
        req[part] = result.data;
      }
    }

    if (errors.length > 0) {
      return sendResponse(res, 400, false, 'Validation failed', { errors });
    }

    return next();
  };
}

module.exports = {
  validate,
  objectIdSchema,
};
