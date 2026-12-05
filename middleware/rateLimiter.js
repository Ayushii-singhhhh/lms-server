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

module.exports = {
  loginRateLimiter,
  resetLoginRateLimiter,
  importRateLimiter,
  resetImportRateLimiter,
  exportRateLimiter,
  resetExportRateLimiter,
};
