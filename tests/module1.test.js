const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');

// Set deterministic test defaults before loading app/env if not already provided
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module1_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
process.env.LOGIN_RATE_LIMIT_MAX = '5';
process.env.LOGIN_RATE_LIMIT_WINDOW_MS = '60000';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const { resetLoginRateLimiter } = require('../middleware/rateLimiter');
const app = require('../app');

function assertIsolatedTestDatabase() {
  const mainUri = env.mongodbUri;
  const testUri = env.mongodbTestUri;

  if (!testUri) {
    throw new Error('ABORTED: MONGODB_TEST_URI is required to run tests.');
  }
  if (mainUri && testUri === mainUri) {
    throw new Error('ABORTED: MONGODB_TEST_URI must be different from MONGODB_URI.');
  }

  if (mainUri) {
    try {
      const mainDbName = new URL(mainUri).pathname.replace(/^\//, '');
      const testDbName = new URL(testUri).pathname.replace(/^\//, '');
      if (mainDbName && testDbName && mainDbName === testDbName) {
        throw new Error(
          `ABORTED: MONGODB_TEST_URI database ("${testDbName}") must differ from MONGODB_URI database.`
        );
      }
    } catch (err) {
      if (err.message.startsWith('ABORTED:')) throw err;
    }
  }
}

assertIsolatedTestDatabase();

describe('Module 1: Authentication & User Management', () => {
  let adminUser;
  let adminToken;

  before(async () => {
    await connectDB(env.mongodbTestUri);
  });

  after(async () => {
    await User.deleteMany({});
    await disconnectDB();
  });

  beforeEach(async () => {
    await resetLoginRateLimiter();
    await User.deleteMany({});
    const passwordHash = await bcrypt.hash('AdminPass123!', 10);
    adminUser = await User.create({
      name: 'Test Admin',
      email: 'admin@test.local',
      phone: '+919999999999',
      passwordHash,
      role: 'admin',
      isActive: true,
    });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.local', password: 'AdminPass123!' });
    assert.equal(loginRes.status, 200);
    adminToken = loginRes.body.data.token;
  });

  it('logs in admin, returns standard response, and never exposes passwordHash', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ADMIN@test.local', password: 'AdminPass123!' });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(res.body.data.token);
    assert.equal(res.body.data.user.email, 'admin@test.local');
    assert.equal(res.body.data.user.passwordHash, undefined);
  });

  it('fetches current user via GET /api/auth/me and rejects unauthenticated requests', async () => {
    const unauth = await request(app).get('/api/auth/me');
    assert.equal(unauth.status, 401);

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.email, 'admin@test.local');
    assert.equal(res.body.data.user.passwordHash, undefined);
  });

  it('changes own password, increments tokenVersion, and invalidates old token', async () => {
    const changeRes = await request(app)
      .put('/api/auth/change-password')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ currentPassword: 'AdminPass123!', newPassword: 'NewAdminPass123!' });

    assert.equal(changeRes.status, 200);

    const oldTokenRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(oldTokenRes.status, 401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.local', password: 'NewAdminPass123!' });
    assert.equal(newLogin.status, 200);
  });

  it('enforces RBAC, duplicate email 409, invalid ObjectId 400, and NoSQL injection blocking', async () => {
    // Create manager & sales as admin
    const mgrRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Manager User',
        email: 'manager@test.local',
        phone: '9876543210',
        password: 'ManagerPass123!',
        role: 'manager',
      });
    assert.equal(mgrRes.status, 201);
    assert.equal(mgrRes.body.data.user.passwordHash, undefined);

    const salesRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Sales User',
        email: 'sales@test.local',
        password: 'SalesPass123!',
        role: 'sales',
      });
    assert.equal(salesRes.status, 201);

    // Duplicate email -> 409
    const dupRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Dup User',
        email: 'sales@test.local',
        password: 'SalesPass123!',
        role: 'sales',
      });
    assert.equal(dupRes.status, 409);

    // Invalid ObjectId -> 400
    const badIdRes = await request(app)
      .put('/api/users/not-a-valid-id')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test' });
    assert.equal(badIdRes.status, 400);

    // NoSQL injection payload -> 400
    const injRes = await request(app)
      .post('/api/auth/login')
      .send({ email: { $ne: '' }, password: 'x' });
    assert.equal(injRes.status, 400);

    // Login as manager & sales
    const mgrLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'manager@test.local', password: 'ManagerPass123!' });
    const mgrToken = mgrLogin.body.data.token;

    const salesLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'sales@test.local', password: 'SalesPass123!' });
    const salesToken = salesLogin.body.data.token;

    // Manager can GET /api/users, cannot POST /api/users
    const mgrList = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${mgrToken}`);
    assert.equal(mgrList.status, 200);

    const mgrCreate = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({
        name: 'Blocked',
        email: 'blocked@test.local',
        password: 'Password123!',
        role: 'sales',
      });
    assert.equal(mgrCreate.status, 403);

    // Sales cannot GET /api/users
    const salesList = await request(app)
      .get('/api/users')
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(salesList.status, 403);
  });

  it('prevents admin self-deactivation and self-role-change', async () => {
    const selfRole = await request(app)
      .put(`/api/users/${adminUser._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'sales' });
    assert.equal(selfRole.status, 403);

    const selfDeactivate = await request(app)
      .patch(`/api/users/${adminUser._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(selfDeactivate.status, 403);
  });

  it('hides deactivated message on wrong password, shows it on right password, and blocks active token', async () => {
    const createRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Target User',
        email: 'target@test.local',
        password: 'TargetPass123!',
        role: 'sales',
      });
    const targetId = createRes.body.data.user.id;

    const targetLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'target@test.local', password: 'TargetPass123!' });
    const targetToken = targetLogin.body.data.token;

    // Deactivate user
    const deactRes = await request(app)
      .patch(`/api/users/${targetId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(deactRes.status, 200);

    // Existing token is blocked
    const meBlocked = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${targetToken}`);
    assert.equal(meBlocked.status, 403);

    // Wrong password on deactivated user -> 401 (not 403)
    const wrongPass = await request(app)
      .post('/api/auth/login')
      .send({ email: 'target@test.local', password: 'WrongPassword!' });
    assert.equal(wrongPass.status, 401);

    // Correct password on deactivated user -> 403
    const rightPass = await request(app)
      .post('/api/auth/login')
      .send({ email: 'target@test.local', password: 'TargetPass123!' });
    assert.equal(rightPass.status, 403);
  });

  it('allows admin to reset user password and invalidates old tokens via tokenVersion', async () => {
    const createRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Reset User',
        email: 'reset@test.local',
        password: 'OldUserPass123!',
        role: 'sales',
      });
    const userId = createRes.body.data.user.id;

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'reset@test.local', password: 'OldUserPass123!' });
    const oldToken = loginRes.body.data.token;

    const resetRes = await request(app)
      .patch(`/api/users/${userId}/password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ newPassword: 'ResetUserPass123!' });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.data.user.passwordHash, undefined);

    const oldTokenCheck = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldToken}`);
    assert.equal(oldTokenCheck.status, 401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'reset@test.local', password: 'ResetUserPass123!' });
    assert.equal(newLogin.status, 200);
  });

  it('blocks disallowed CORS origins and rate-limits excessive login attempts', async () => {
    const corsRes = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');
    assert.equal(corsRes.status, 403);

    // Reset counter so this test deterministically verifies max (5) attempts -> 429 on 6th
    await resetLoginRateLimiter();
    for (let i = 0; i < 5; i += 1) {
      const attemptRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'admin@test.local', password: 'WrongPassword!' });
      assert.equal(attemptRes.status, 401);
    }
    const limitedRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.local', password: 'WrongPassword!' });
    assert.equal(limitedRes.status, 429);
    assert.equal(limitedRes.body.success, false);
  });

  it('exposes public GET /api/health and handles FRONTEND_URL trailing slash in CORS', async () => {
    const healthRes = await request(app).get('/api/health');
    assert.equal(healthRes.status, 200);
    assert.deepEqual(healthRes.body, { success: true, message: 'ok' });

    const originalFrontendUrl = env.frontendUrl;
    env.frontendUrl = 'https://lms.example.com/';
    try {
      const allowedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://lms.example.com');
      assert.equal(allowedRes.status, 200);
      assert.equal(allowedRes.headers['access-control-allow-origin'], 'https://lms.example.com');

      const blockedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://other.example.com');
      assert.equal(blockedRes.status, 403);
    } finally {
      env.frontendUrl = originalFrontendUrl;
    }
  });
});
