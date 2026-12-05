const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module9_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const FollowUp = require('../models/FollowUp');
const { seedMasterData } = require('../db/seedMasterData');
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

describe('Module 9: Dashboard & Reports', () => {
  let adminToken;
  let sales1Token;
  let adminUser;
  let managerUser;
  let sales1User;
  let sales2User;
  let inactiveSalesUser;
  let websiteSrc;
  let inactiveSrc;
  let newStage;
  let wonStage;
  let lostStage;
  let inactiveStage;

  before(async () => {
    await connectDB(env.mongodbTestUri);
    await Promise.all([
      LeadSource.syncIndexes(),
      LeadStage.syncIndexes(),
      Lead.syncIndexes(),
      LeadActivity.syncIndexes(),
      FollowUp.syncIndexes(),
    ]);
  });

  after(async () => {
    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
      Lead.deleteMany({}),
      LeadActivity.deleteMany({}),
      FollowUp.deleteMany({}),
    ]);
    await disconnectDB();
  });

  beforeEach(async () => {
    await resetLoginRateLimiter();
    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
      Lead.deleteMany({}),
      LeadActivity.deleteMany({}),
      FollowUp.deleteMany({}),
    ]);

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    const users = await User.insertMany([
      { name: 'Admin Nine', email: 'admin9@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Manager Nine', email: 'manager9@test.local', passwordHash, role: 'manager', isActive: true },
      { name: 'Sales Nine A', email: 'sales9a@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Nine B', email: 'sales9b@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Inactive Sales', email: 'inactive9@test.local', passwordHash, role: 'sales', isActive: false },
    ]);
    [adminUser, managerUser, sales1User, sales2User, inactiveSalesUser] = users;

    await seedMasterData({ connect: false });
    websiteSrc = await LeadSource.findOne({ name: 'Website' });
    inactiveSrc = await LeadSource.create({ name: 'Old Print Ads', isActive: false, sortOrder: 50 });

    newStage = await LeadStage.findOne({ name: 'New' });
    wonStage = await LeadStage.findOne({ type: 'won' });
    lostStage = await LeadStage.findOne({ type: 'lost' });
    inactiveStage = await LeadStage.create({
      name: 'Archived Stage',
      sortOrder: 80,
      color: '#64748B',
      type: 'open',
      isActive: false,
    });

    const [aRes, s1Res] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin9@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales9a@test.local', password: 'TestPass123!' }),
    ]);
    adminToken = aRes.body.data.token;
    sales1Token = s1Res.body.data.token;

    const danglingId = new mongoose.Types.ObjectId();

    const insertedLeads = await Lead.insertMany([
      {
        name: 'R1 Won',
        phone: '9800090001',
        phoneNormalized: '9800090001',
        source: websiteSrc._id,
        stage: wonStage._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-01T10:00:00.000+05:30'),
      },
      {
        name: 'R2 Won',
        phone: '9800090002',
        phoneNormalized: '9800090002',
        source: websiteSrc._id,
        stage: wonStage._id,
        assignedTo: sales2User._id,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-01T15:00:00.000+05:30'),
      },
      {
        name: 'R3 Lost',
        phone: '9800090003',
        phoneNormalized: '9800090003',
        source: inactiveSrc._id,
        stage: lostStage._id,
        assignedTo: inactiveSalesUser._id,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-03T12:00:00.000+05:30'),
      },
      {
        name: 'R4 Open Unassigned Dangling Source',
        phone: '9800090004',
        phoneNormalized: '9800090004',
        source: danglingId,
        stage: inactiveStage._id,
        assignedTo: null,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-03T23:50:00.000+05:30'),
      },
      {
        name: 'R5 Deleted',
        phone: '9800090005',
        phoneNormalized: '9800090005',
        source: websiteSrc._id,
        stage: wonStage._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-02T10:00:00.000+05:30'),
        isDeleted: true,
      },
    ]);

    const now = Date.now();
    await FollowUp.insertMany([
      {
        lead: insertedLeads[0]._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now - 60 * 60 * 1000), // overdue
        status: 'pending',
      },
      {
        lead: insertedLeads[1]._id,
        assignedTo: sales2User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now - 30 * 60 * 1000), // overdue
        status: 'pending',
      },
      {
        lead: insertedLeads[0]._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date('2026-12-01T12:00:00.000+05:30'),
        status: 'done',
        completedAt: new Date('2026-12-02T14:00:00.000+05:30'),
      },
      {
        lead: insertedLeads[4]._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now - 15 * 60 * 1000),
        status: 'pending',
        leadIsDeleted: true,
      },
    ]);
  });

  it('matches totals across overview, by-source, by-stage, and by-user, and handles conversionRate, snapshots, and dangling refs', async () => {
    const query = 'createdFrom=2026-12-01&createdTo=2026-12-04';
    const [ovRes, srcRes, stgRes, usrRes] = await Promise.all([
      request(app).get(`/api/reports/overview?${query}`).set('Authorization', `Bearer ${adminToken}`),
      request(app).get(`/api/reports/by-source?${query}`).set('Authorization', `Bearer ${adminToken}`),
      request(app).get(`/api/reports/by-stage?${query}`).set('Authorization', `Bearer ${adminToken}`),
      request(app).get(`/api/reports/by-user?${query}`).set('Authorization', `Bearer ${adminToken}`),
    ]);

    assert.equal(ovRes.status, 200);
    assert.equal(srcRes.status, 200);
    assert.equal(stgRes.status, 200);
    assert.equal(usrRes.status, 200);

    const ov = ovRes.body.data;
    assert.deepEqual(ov.range, { from: '2026-12-01', to: '2026-12-04' });
    assert.equal(ov.totalLeads, 4);
    assert.equal(ov.wonLeads, 2);
    assert.equal(ov.lostLeads, 1);
    assert.equal(ov.openLeads, 1);
    assert.equal(ov.unassignedLeads, 1);
    assert.equal(ov.conversionRate, 66.7); // 2 / 3 * 100 = 66.666 -> 66.7
    assert.equal(ov.followUps.overdue, 2); // deleted lead's follow-up excluded
    assert.equal(ov.followUps.completedInRange, 1);

    // Cross-endpoint sum consistency
    const sumBySource = srcRes.body.data.sources.reduce((acc, s) => acc + s.total, 0);
    const sumByStage = stgRes.body.data.stages.reduce((acc, s) => acc + s.total, 0);
    const sumByUser = usrRes.body.data.users.reduce((acc, u) => acc + u.total, 0);
    assert.equal(sumBySource, ov.totalLeads);
    assert.equal(sumByStage, ov.totalLeads);
    assert.equal(sumByUser, ov.totalLeads);

    // Inactive source & Unknown dangling source present
    const unknownSrc = srcRes.body.data.sources.find((s) => s.name === 'Unknown');
    assert.equal(unknownSrc.total, 1);
    assert.equal(unknownSrc.conversionRate, null);

    // Inactive stage with leads present
    const archStage = stgRes.body.data.stages.find((s) => s.name === 'Archived Stage');
    assert.equal(archStage.total, 1);
    assert.equal(archStage.isActive, false);

    // by-user includes active manager (0 leads), inactive sales with leads, and Unassigned row
    const mgrRow = usrRes.body.data.users.find((u) => u.userId === String(managerUser._id));
    assert.equal(mgrRow.total, 0);
    const inactiveRow = usrRes.body.data.users.find(
      (u) => u.userId === String(inactiveSalesUser._id)
    );
    assert.equal(inactiveRow.total, 1);
    assert.equal(inactiveRow.isActive, false);
    const unassignedRow = usrRes.body.data.users.find((u) => u.userId === null);
    assert.equal(unassignedRow.name, 'Unassigned');
    assert.equal(unassignedRow.total, 1);
  });

  it('enforces sales scope across reports (ignoring assignedTo param) and blocks sales from by-user (403)', async () => {
    const query = `createdFrom=2026-12-01&createdTo=2026-12-04&assignedTo=${sales2User._id}`;

    const ovSales = await request(app)
      .get(`/api/reports/overview?${query}`)
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(ovSales.status, 200);
    assert.equal(ovSales.body.data.totalLeads, 1);
    assert.equal(ovSales.body.data.followUps.overdue, 1);

    const byUserSales = await request(app)
      .get('/api/reports/by-user')
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(byUserSales.status, 403);
  });

  it('returns zero-filled daily and Monday-start IST weekly trend points', async () => {
    const dailyRes = await request(app)
      .get('/api/reports/trend?createdFrom=2026-12-01&createdTo=2026-12-04&granularity=day')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(dailyRes.status, 200);
    assert.deepEqual(dailyRes.body.data.points, [
      { date: '2026-12-01', count: 2 },
      { date: '2026-12-02', count: 0 },
      { date: '2026-12-03', count: 2 },
      { date: '2026-12-04', count: 0 },
    ]);

    // 2026-12-01 is Tuesday -> Monday of that week is 2026-11-30
    const weeklyRes = await request(app)
      .get('/api/reports/trend?createdFrom=2026-12-01&createdTo=2026-12-08&granularity=week')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(weeklyRes.status, 200);
    assert.deepEqual(weeklyRes.body.data.points, [
      { weekStart: '2026-11-30', count: 4 },
      { weekStart: '2026-12-07', count: 0 },
    ]);
  });

  it('rejects invalid params (unknown, bad ObjectId, range > 366, createdFrom > createdTo, bad granularity) with 400', async () => {
    for (const url of [
      '/api/reports/overview?unknown=1',
      '/api/reports/by-source?source=bad-id',
      '/api/reports/by-stage?assignedTo=bad-id',
      '/api/reports/overview?createdFrom=2026-12-05&createdTo=2026-12-01',
      '/api/reports/overview?createdFrom=2025-01-01&createdTo=2026-01-05',
      '/api/reports/trend?granularity=month',
    ]) {
      assert.equal(
        (await request(app).get(url).set('Authorization', `Bearer ${adminToken}`)).status,
        400,
        `Expected 400 for ${url}`
      );
    }
  });
});
