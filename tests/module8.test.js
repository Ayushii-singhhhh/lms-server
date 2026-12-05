const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module8_suite';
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

describe('Module 8: Kanban Pipeline Board', () => {
  let adminToken;
  let sales1Token;
  let adminUser;
  let sales1User;
  let sales2User;
  let websiteSrc;
  let fbSrc;
  let newStage;
  let contactedStage;
  let inactiveWithLeadsStage;
  let inactiveEmptyStage;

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
      { name: 'Admin Eight', email: 'admin8@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Sales Eight A', email: 'sales8a@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Eight B', email: 'sales8b@test.local', passwordHash, role: 'sales', isActive: true },
    ]);
    adminUser = users[0];
    sales1User = users[1];
    sales2User = users[2];

    await seedMasterData({ connect: false });
    websiteSrc = await LeadSource.findOne({ name: 'Website' });
    fbSrc = await LeadSource.findOne({ name: 'Facebook Ads' });
    newStage = await LeadStage.findOne({ name: 'New' });
    contactedStage = await LeadStage.findOne({ name: 'Contacted' });

    inactiveWithLeadsStage = await LeadStage.create({
      name: 'Legacy Stage',
      sortOrder: 90,
      color: '#64748B',
      type: 'open',
      isActive: false,
    });
    inactiveEmptyStage = await LeadStage.create({
      name: 'Empty Inactive Stage',
      sortOrder: 91,
      color: '#64748B',
      type: 'open',
      isActive: false,
    });

    const [aRes, s1Res] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin8@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales8a@test.local', password: 'TestPass123!' }),
    ]);
    adminToken = aRes.body.data.token;
    sales1Token = s1Res.body.data.token;

    const leads = await Lead.insertMany([
      {
        name: 'Lead N1',
        phone: '9800080001',
        phoneNormalized: '9800080001',
        email: 'secret1@test.com',
        notes: 'Private notes',
        utmSource: 'google',
        source: websiteSrc._id,
        stage: newStage._id,
        stageChangedAt: new Date('2026-12-01T10:00:00.000+05:30'),
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-01T10:00:00.000+05:30'),
      },
      {
        name: 'Lead N2',
        phone: '9800080002',
        phoneNormalized: '9800080002',
        source: fbSrc._id,
        stage: newStage._id,
        stageChangedAt: new Date('2026-12-03T10:00:00.000+05:30'),
        assignedTo: sales2User._id,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-03T10:00:00.000+05:30'),
      },
      {
        name: 'Lead N3',
        phone: '9800080003',
        phoneNormalized: '9800080003',
        source: websiteSrc._id,
        stage: newStage._id,
        stageChangedAt: new Date('2026-12-02T10:00:00.000+05:30'),
        assignedTo: null,
        createdBy: adminUser._id,
        createdAt: new Date('2026-12-02T10:00:00.000+05:30'),
      },
      {
        name: 'Lead Legacy',
        phone: '9800080004',
        phoneNormalized: '9800080004',
        source: websiteSrc._id,
        stage: inactiveWithLeadsStage._id,
        stageChangedAt: new Date('2026-12-02T11:00:00.000+05:30'),
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
      },
      {
        name: 'Deleted Lead',
        phone: '9800080005',
        phoneNormalized: '9800080005',
        source: websiteSrc._id,
        stage: contactedStage._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        isDeleted: true,
      },
    ]);

    const now = Date.now();
    await FollowUp.insertMany([
      {
        lead: leads[0]._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now - 60 * 60 * 1000), // overdue
        type: 'call',
        status: 'pending',
      },
      {
        lead: leads[0]._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now + 2 * 60 * 60 * 1000), // later
        type: 'email',
        status: 'pending',
      },
      {
        lead: leads[4]._id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now - 30 * 60 * 1000),
        type: 'call',
        status: 'pending',
        leadIsDeleted: true,
      },
    ]);
  });

  it('returns ordered columns (including empty active & non-empty inactive), sorted cards, follow-up flags, and strips private fields', async () => {
    const res = await request(app)
      .get('/api/leads/board')
      .set('Authorization', `Bearer ${adminToken}`);

    assert.equal(res.status, 200);
    const cols = res.body.data.columns;

    // 7 active stages + 1 inactiveWithLeadsStage = 8 (empty inactive stage excluded)
    assert.equal(cols.length, 8);
    assert.equal(cols[0].stage.name, 'New');
    assert.equal(cols[0].total, 3);
    assert.equal(cols[0].hasMore, false);
    assert.deepEqual(
      cols[0].leads.map((l) => l.name),
      ['Lead N2', 'Lead N3', 'Lead N1']
    );

    // Card fields check: follow-up info present, private fields absent
    const n1Card = cols[0].leads.find((l) => l.name === 'Lead N1');
    assert.ok(n1Card.nextFollowUpAt);
    assert.equal(n1Card.hasOverdueFollowUp, true);
    assert.equal(n1Card.email, undefined);
    assert.equal(n1Card.notes, undefined);
    assert.equal(n1Card.utmSource, undefined);
    assert.equal(n1Card.createdBy, undefined);

    // Contacted stage has 0 (deleted lead excluded)
    const contactedCol = cols.find((c) => c.stage.id === String(contactedStage._id));
    assert.equal(contactedCol.total, 0);
    assert.equal(contactedCol.leads.length, 0);

    // Inactive stage with leads is included with isActive: false
    const legacyCol = cols.find((c) => c.stage.id === String(inactiveWithLeadsStage._id));
    assert.ok(legacyCol);
    assert.equal(legacyCol.stage.isActive, false);
    assert.equal(legacyCol.total, 1);
    assert.equal(cols.some((c) => c.stage.id === String(inactiveEmptyStage._id)), false);
  });

  it('supports perStage pagination and single-column stage + page loading', async () => {
    const page1Res = await request(app)
      .get('/api/leads/board?perStage=2')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(page1Res.status, 200);
    const newCol1 = page1Res.body.data.columns[0];
    assert.equal(newCol1.total, 3);
    assert.equal(newCol1.hasMore, true);
    assert.deepEqual(
      newCol1.leads.map((l) => l.name),
      ['Lead N2', 'Lead N3']
    );

    const page2Res = await request(app)
      .get(`/api/leads/board?perStage=2&stage=${newStage._id}&page=2`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(page2Res.status, 200);
    assert.equal(page2Res.body.data.columns.length, 1);
    assert.equal(page2Res.body.data.columns[0].hasMore, false);
    assert.deepEqual(
      page2Res.body.data.columns[0].leads.map((l) => l.name),
      ['Lead N1']
    );
  });

  it('applies filters, regex-safe search, and strict sales scope (even with assignedTo param)', async () => {
    // Filter by unassigned + source
    const filtered = await request(app)
      .get(`/api/leads/board?assignedTo=unassigned&source=${websiteSrc._id}&createdFrom=2026-12-02&createdTo=2026-12-02`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.data.columns[0].total, 1);
    assert.equal(filtered.body.data.columns[0].leads[0].name, 'Lead N3');

    // Special regex chars search does not crash
    const specialSearch = await request(app)
      .get('/api/leads/board')
      .query({ search: '.*+?^${}()|[]\\' })
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(specialSearch.status, 200);
    assert.equal(specialSearch.body.data.columns[0].total, 0);

    // Sales board without assignedTo filter -> only sales1User's lead counted
    const salesOwnBoard = await request(app)
      .get('/api/leads/board')
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(salesOwnBoard.status, 200);
    assert.equal(salesOwnBoard.body.data.columns[0].total, 1);
    assert.equal(salesOwnBoard.body.data.columns[0].leads[0].name, 'Lead N1');

    // Sales passes assignedTo=sales2User -> 0 results, sales2's leads not shown or counted
    const salesScope = await request(app)
      .get(`/api/leads/board?assignedTo=${sales2User._id}`)
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(salesScope.status, 200);
    const salesNewCol = salesScope.body.data.columns[0];
    assert.equal(salesNewCol.total, 0);
    assert.equal(salesNewCol.leads.length, 0);
  });

  it('rejects invalid params (page without stage, perStage > 50, unknown param, bad ObjectId) and 404 on missing stage', async () => {
    for (const url of [
      '/api/leads/board?page=2',
      '/api/leads/board?perStage=51',
      '/api/leads/board?unknownParam=1',
      '/api/leads/board?source=bad-id',
      '/api/leads/board?createdFrom=2026-12-05&createdTo=2026-12-01',
    ]) {
      assert.equal(
        (await request(app).get(url).set('Authorization', `Bearer ${adminToken}`)).status,
        400,
        `Expected 400 for ${url}`
      );
    }

    const missingStage = await request(app)
      .get(`/api/leads/board?stage=${new mongoose.Types.ObjectId()}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(missingStage.status, 404);
  });
});
