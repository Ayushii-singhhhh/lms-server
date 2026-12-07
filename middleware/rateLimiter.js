const { rateLimit, MemoryStore } = require('express-rate-limit');
const env = require('../config/env');
const { sendResponse } = require('../utils/response');

const loginRateLimitStore = new MemoryStore();

const loginRateLimiter = rateLimit({
  windowMs: env.loginRateLimitWindowMs,
  max: env.loginRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  store: loginRateLimitStore,
  handler: (_req, res) => {
    return sendResponse(
      res,
      429,
      false,
      'Too many login attempts. Please try again later.',
      null
    );
  },
});

function resetLoginRateLimiter() {
  return loginRateLimitStore.resetAll();
}

const importRateLimitStore = new MemoryStore();

const importRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.IMPORT_RATE_LIMIT_MAX) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  store: importRateLimitStore,
  handler: (_req, res) => {
    return sendResponse(
      res,
      429,
      false,
      'Too many import requests. Please try again later.',
      null
    );
  },
});

function resetImportRateLimiter() {
  return importRateLimitStore.resetAll();
}

const exportRateLimitStore = new MemoryStore();

const exportRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.EXPORT_RATE_LIMIT_MAX) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  store: exportRateLimitStore,
  handler: (_req, res) => {
    return sendResponse(
      res,
      429,
      false,
      'Too many export requests. Please try again later.',
      null
    );
  },
});

function resetExportRateLimiter() {
  return exportRateLimitStore.resetAll();
}

const publicInvalidKeyStore = new MemoryStore();
const publicKeyMinuteStore = new MemoryStore();
const publicKeyHourStore = new MemoryStore();
const publicBrowserIpStore = new MemoryStore();

const publicGeneric429Handler = (_req, res) => {
  return sendResponse(
    res,
    429,
    false,
    'Too many requests. Please try again later.',
    null
  );
};

// (a) Invalid/missing X-Site-Key attempts: per IP (20/hour)
const publicInvalidKeyRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.PUBLIC_INVALID_KEY_MAX_HOUR) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  store: publicInvalidKeyStore,
  handler: publicGeneric429Handler,
});

// (b) Valid site key limits: keyed by site key digest (NOT IP)
const publicKeyMinuteRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.PUBLIC_KEY_MAX_MINUTE) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  store: publicKeyMinuteStore,
  keyGenerator: (req) => req.publicSiteKeyDigest || 'unknown-key',
  handler: publicGeneric429Handler,
});

const publicKeyHourRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.PUBLIC_KEY_MAX_HOUR) || 1000,
  standardHeaders: true,
  legacyHeaders: false,
  store: publicKeyHourStore,
  keyGenerator: (req) => req.publicSiteKeyDigest || 'unknown-key',
  handler: publicGeneric429Handler,
});

// Browser (Origin header present) generous per-IP limit (30/minute)
const publicBrowserIpRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.PUBLIC_BROWSER_IP_MAX_MINUTE) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: publicBrowserIpStore,
  skip: (req) => !req.get('origin'),
  handler: publicGeneric429Handler,
});

async function resetPublicLeadRateLimiters() {
  await Promise.all([
    publicInvalidKeyStore.resetAll(),
    publicKeyMinuteStore.resetAll(),
    publicKeyHourStore.resetAll(),
    publicBrowserIpStore.resetAll(),
  ]);
}

module.exports = {
  loginRateLimiter,
  resetLoginRateLimiter,
  importRateLimiter,
  resetImportRateLimiter,
  exportRateLimiter,
  resetExportRateLimiter,
  publicInvalidKeyRateLimiter,
  publicKeyMinuteRateLimiter,
  publicKeyHourRateLimiter,
  publicBrowserIpRateLimiter,
  resetPublicLeadRateLimiters,
};
