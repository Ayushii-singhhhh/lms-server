const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const jwtSecret = process.env.JWT_SECRET ? process.env.JWT_SECRET.trim() : '';
if (!jwtSecret) {
  console.error('FATAL: JWT_SECRET is missing in environment variables.');
  process.exit(1);
}

const publicSiteKeys = (process.env.PUBLIC_SITE_KEYS || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

for (const key of publicSiteKeys) {
  if (key.length < 32) {
    console.error('FATAL: Each key in PUBLIC_SITE_KEYS must be at least 32 characters.');
    process.exit(1);
  }
}

const publicAllowedOrigins = (process.env.PUBLIC_ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
  .filter(Boolean);

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongodbUri: process.env.MONGODB_URI ? process.env.MONGODB_URI.trim() : '',
  mongodbTestUri: process.env.MONGODB_TEST_URI ? process.env.MONGODB_TEST_URI.trim() : '',
  jwtSecret,
  jwtExpiresIn: (process.env.JWT_EXPIRES_IN || '1d').trim(),
  frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/+$/, ''),
  publicSiteKeys,
  publicAllowedOrigins,
  loginRateLimitWindowMs: Number(process.env.LOGIN_RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  loginRateLimitMax: Number(process.env.LOGIN_RATE_LIMIT_MAX) || 10,
  adminSeed: {
    name: process.env.ADMIN_NAME ? process.env.ADMIN_NAME.trim() : '',
    email: process.env.ADMIN_EMAIL ? process.env.ADMIN_EMAIL.trim().toLowerCase() : '',
    phone: process.env.ADMIN_PHONE ? process.env.ADMIN_PHONE.trim() : '',
    password: process.env.ADMIN_PASSWORD || '',
  },
};

module.exports = env;
