const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const env = require('../config/env');
const publicLeadController = require('../controllers/publicLeadController');
const {
  publicInvalidKeyRateLimiter,
  publicKeyMinuteRateLimiter,
  publicKeyHourRateLimiter,
  publicBrowserIpRateLimiter,
} = require('../middleware/rateLimiter');
const { validate } = require('../middleware/validate');
const { sendResponse } = require('../utils/response');

const router = express.Router();

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '').toLowerCase();
}

function publicCorsMiddleware(req, res, next) {
  const origin = req.get('origin');
  if (!origin) {
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  }

  const normalizedOrigin = normalizeOrigin(origin);
  if (!env.publicAllowedOrigins.includes(normalizedOrigin)) {
    return sendResponse(res, 403, false, 'Origin not allowed', null);
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Site-Key');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
}

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function authenticatePublicSiteKey(req, res, next) {
  const configuredKeys = env.publicSiteKeys || [];
  if (configuredKeys.length === 0) {
    return sendResponse(res, 503, false, 'Public lead capture is not configured', null);
  }

  const providedKey = req.get('x-site-key');
  if (!providedKey || typeof providedKey !== 'string') {
    return publicInvalidKeyRateLimiter(req, res, () =>
      sendResponse(res, 401, false, 'Unauthorized', null)
    );
  }

  const providedDigest = sha256Buffer(providedKey.trim());
  let matched = false;
  for (const allowedKey of configuredKeys) {
    const allowedDigest = sha256Buffer(allowedKey);
    if (crypto.timingSafeEqual(providedDigest, allowedDigest)) {
      matched = true;
    }
  }

  if (!matched) {
    return publicInvalidKeyRateLimiter(req, res, () =>
      sendResponse(res, 401, false, 'Unauthorized', null)
    );
  }

  req.publicSiteKeyDigest = providedDigest.toString('hex');
  return next();
}

const touchObjectSchema = z
  .object({
    utm_source: z.string().trim().max(150).optional(),
    utm_medium: z.string().trim().max(150).optional(),
    utm_campaign: z.string().trim().max(150).optional(),
    utm_content: z.string().trim().max(150).optional(),
    gclid: z.string().trim().max(200).optional(),
    fbclid: z.string().trim().max(200).optional(),
    referrer: z.string().trim().max(500).optional(),
    landingPage: z.string().trim().max(500).optional(),
    at: z.string().trim().max(100).optional(),
  })
  .strict()
  .optional();

const createPublicLeadSchema = {
  body: z
    .object({
      hp_token: z.string().max(200).optional(),
      name: z
        .string({ required_error: 'Name is required' })
        .trim()
        .min(2, 'Name must be at least 2 characters')
        .max(100, 'Name cannot exceed 100 characters'),
      phone: z
        .string({ required_error: 'Phone number is required' })
        .trim()
        .refine(
          (val) => {
            const digits = val.replace(/\D/g, '');
            return digits.length >= 10 && digits.length <= 15;
          },
          { message: 'Phone number must contain between 10 and 15 digits' }
        ),
      email: z
        .string()
        .trim()
        .max(254, 'Email cannot exceed 254 characters')
        .email('Please provide a valid email address')
        .optional()
        .or(z.literal(''))
        .transform((val) => (val === '' ? undefined : val)),
      company: z.string().trim().max(120, 'Company cannot exceed 120 characters').optional(),
      service: z.string().trim().max(100, 'Service cannot exceed 100 characters').optional(),
      budget: z.string().trim().max(50, 'Budget cannot exceed 50 characters').optional(),
      message: z.string().trim().max(1000, 'Message cannot exceed 1000 characters').optional(),
      pageUrl: z.string().trim().max(500).optional(),
      utmSource: z.string().trim().max(150).optional(),
      utmMedium: z.string().trim().max(150).optional(),
      utmCampaign: z.string().trim().max(150).optional(),
      utmContent: z.string().trim().max(150).optional(),
      gclid: z.string().trim().max(200).optional(),
      fbclid: z.string().trim().max(200).optional(),
      referrer: z.string().trim().max(500).optional(),
      landingPage: z.string().trim().max(500).optional(),
      externalRef: z.string().trim().min(1).max(100).optional(),
      firstTouch: touchObjectSchema,
      lastTouch: touchObjectSchema,
    })
    .strict(),
};

router.use(publicCorsMiddleware);
router.use(express.json({ limit: '10kb' }));
router.use((err, _req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return sendResponse(res, 413, false, 'Request payload too large', null);
  }
  if (err && err.type === 'entity.parse.failed') {
    return sendResponse(res, 400, false, 'Invalid JSON payload', null);
  }
  return next(err);
});

router.post(
  '/leads',
  authenticatePublicSiteKey,
  publicKeyMinuteRateLimiter,
  publicKeyHourRateLimiter,
  publicBrowserIpRateLimiter,
  validate(createPublicLeadSchema),
  publicLeadController.createPublicLead
);

module.exports = router;
