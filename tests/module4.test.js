const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module4_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const Lead = require('../models/Lead');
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

describe('Module 4: Lead Search, Filters, Sorting & Pagination', () => {
  let adminToken;
  let salesToken;
  let adminUser;
  let salesUser1;
  let salesUser2;
  let websiteSrc;
  let fbSrc;
  let newStage;
  let contactedStage;

  before(async () => {
    await connectDB(env.mongodbTestUri);
    await Promise.all([
      LeadSource.syncIndexes(),
      LeadStage.syncIndexes(),
      Lead.syncIndexes(),
    ]);
  });

  after(async () => {
    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
      Lead.deleteMany({}),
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
    ]);

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    const users = await User.insertMany([
      { name: 'Admin', email: 'admin4@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Sales One', email: 'sales4a@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Two', email: 'sales4b@test.local', passwordHash, role: 'sales', isActive: true },
    ]);
    adminUser = users[0];
    salesUser1 = users[1];
    salesUser2 = users[2];

    await seedMasterData({ connect: false });
    websiteSrc = await LeadSource.findOne({ name: 'Website' });
    fbSrc = await LeadSource.findOne({ name: 'Facebook Ads' });
    newStage = await LeadStage.findOne({ name: 'New' });
    contactedStage = await LeadStage.findOne({ name: 'Contacted' });

    const [aRes, sRes] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin4@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales4a@test.local', password: 'TestPass123!' }),
    ]);
    adminToken = aRes.body.data.token;
    salesToken = sRes.body.data.token;

    await Lead.insertMany([
      {
        name: 'alice Sharma',
        phone: '+91 98765-43210',
        phoneNormalized: '9876543210',
        email: 'alice@zenith.io',
        company: 'Zenith Tech',
        source: websiteSrc._id,
        stage: newStage._id,
        stageChangedAt: new Date('2026-12-01T10:00:00.000+05:30'),
        assignedTo: salesUser1._id,
        createdBy: adminUser._id,
        createdVia: 'website_form',
        createdAt: new Date('2026-12-01T10:00:00.000+05:30'),
      },
      {
        name: 'Bob Mehta',
        phone: '9811122233',
        phoneNormalized: '9811122233',
        email: 'bob@alpha.com',
        company: 'Alpha Systems',
        source: fbSrc._id,
        stage: contactedStage._id,
        stageChangedAt: new Date('2026-12-03T18:00:00.000+05:30'),
        assignedTo: salesUser2._id,
        createdBy: adminUser._id,
        createdVia: 'facebook_ads',
        createdAt: new Date('2026-12-02T23:30:00.000+05:30'),
      },
      {
        name: 'Charlie Patel',
        phone: '9899900011',
        phoneNormalized: '9899900011',
        email: 'charlie@beta.in',
        company: 'Beta Corp',
        source: websiteSrc._id,
        stage: contactedStage._id,
        stageChangedAt: new Date('2026-12-02T12:00:00.000+05:30'),
        assignedTo: null,
        createdBy: adminUser._id,
        createdVia: 'manual',
        createdAt: new Date('2026-12-03T23:50:00.000+05:30'),
      },
      {
        name: 'Deleted Lead',
        phone: '9800000099',
        phoneNormalized: '9800000099',
        email: 'deleted@test.com',
        source: websiteSrc._id,
        stage: newStage._id,
        assignedTo: salesUser1._id,
        createdBy: adminUser._id,
        isDeleted: true,
      },
    ]);
  });

  it('searches by name, company, email, phone formats (with sanitizeFilter ON), and handles special regex chars & empty search', async () => {
    assert.equal(mongoose.get('sanitizeFilter'), true);

    // Name (case-insensitive)
    const byName = await request(app)
      .get('/api/leads?search=ALICE')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byName.status, 200);
    assert.equal(byName.body.data.leads.length, 1);
    assert.equal(byName.body.data.leads[0].name, 'alice Sharma');

    // Company
    const byCompany = await request(app)
      .get('/api/leads?search=alpha')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byCompany.status, 200);
    assert.equal(byCompany.body.data.leads.length, 1);
    assert.equal(byCompany.body.data.leads[0].name, 'Bob Mehta');

    // Email
    const byEmail = await request(app)
      .get('/api/leads?search=BETA.IN')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byEmail.status, 200);
    assert.equal(byEmail.body.data.leads[0].name, 'Charlie Patel');

    // Phone across formats (+91 9876543210 vs 654321)
    const byPhone1 = await request(app)
      .get('/api/leads')
      .query({ search: '+91 9876543210' })
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byPhone1.status, 200);
    assert.equal(byPhone1.body.data.leads.length, 1);
    assert.equal(byPhone1.body.data.leads[0].name, 'alice Sharma');

    const byPhonePartial = await request(app)
      .get('/api/leads?search=112223')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byPhonePartial.status, 200);
    assert.equal(byPhonePartial.body.data.leads[0].name, 'Bob Mehta');

    // Special regex chars should not crash
    const specialSearch = await request(app)
      .get('/api/leads')
      .query({ search: '.*+?^${}()|[]\\' })
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(specialSearch.status, 200);
    assert.equal(specialSearch.body.data.leads.length, 0);

    // Whitespace-only search is ignored (returns all 3 non-deleted)
    const emptySearch = await request(app)
      .get('/api/leads')
      .query({ search: '   ' })
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(emptySearch.status, 200);
    assert.equal(emptySearch.body.data.pagination.total, 3);
  });

  it('filters by source, stage, assignedTo, unassigned, createdVia, and Asia/Kolkata date range', async () => {
    const bySource = await request(app)
      .get(`/api/leads?source=${fbSrc._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(bySource.status, 200);
    assert.equal(bySource.body.data.pagination.total, 1);
    assert.equal(bySource.body.data.leads[0].name, 'Bob Mehta');

    const byUnassigned = await request(app)
      .get('/api/leads?assignedTo=unassigned')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byUnassigned.status, 200);
    assert.equal(byUnassigned.body.data.leads.length, 1);
    assert.equal(byUnassigned.body.data.leads[0].name, 'Charlie Patel');

    const byCreatedVia = await request(app)
      .get('/api/leads?createdVia=website_form')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byCreatedVia.status, 200);
    assert.equal(byCreatedVia.body.data.leads[0].name, 'alice Sharma');

    // Date range in Asia/Kolkata: 2026-12-03T23:50:00+05:30 is included when createdTo=2026-12-03
    const byDate = await request(app)
      .get('/api/leads?createdFrom=2026-12-02&createdTo=2026-12-03')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(byDate.status, 200);
    assert.equal(byDate.body.data.pagination.total, 2);

    // Combined filter + search ($and)
    const combined = await request(app)
      .get(`/api/leads?source=${websiteSrc._id}&stage=${contactedStage._id}&search=charlie`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(combined.status, 200);
    assert.equal(combined.body.data.pagination.total, 1);
    assert.equal(combined.body.data.leads[0].name, 'Charlie Patel');
  });

  it('sorts with collation on name, stageChangedAt, default newest first, and handles page > totalPages', async () => {
    // Default newest first (Charlie 12-03, Bob 12-02, alice 12-01)
    const defaultSort = await request(app)
      .get('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(defaultSort.status, 200);
    assert.equal(defaultSort.body.data.pagination.limit, 10);
    assert.deepEqual(
      defaultSort.body.data.leads.map((l) => l.name),
      ['Charlie Patel', 'Bob Mehta', 'alice Sharma']
    );

    // Sort by name asc with collation -> alice before Bob
    const nameAsc = await request(app)
      .get('/api/leads?sort=name&order=asc')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(nameAsc.status, 200);
    assert.deepEqual(
      nameAsc.body.data.leads.map((l) => l.name),
      ['alice Sharma', 'Bob Mehta', 'Charlie Patel']
    );

    // Sort by stageChangedAt desc -> Bob (12-03), Charlie (12-02), alice (12-01)
    const stageDesc = await request(app)
      .get('/api/leads?sort=stageChangedAt&order=desc')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(stageDesc.status, 200);
    assert.deepEqual(
      stageDesc.body.data.leads.map((l) => l.name),
      ['Bob Mehta', 'Charlie Patel', 'alice Sharma']
    );

    // page > totalPages returns 200 with empty array and accurate total/totalPages
    const outOfRange = await request(app)
      .get('/api/leads?page=5&limit=2')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(outOfRange.status, 200);
    assert.equal(outOfRange.body.data.leads.length, 0);
    assert.equal(outOfRange.body.data.pagination.total, 3);
    assert.equal(outOfRange.body.data.pagination.totalPages, 2);
  });

  it('enforces sales scope over filters and search (separate $and items)', async () => {
    // Sales searching for Bob's name or phone (owned by salesUser2) -> 0 results
    const searchOtherName = await request(app)
      .get('/api/leads?search=Bob')
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(searchOtherName.status, 200);
    assert.equal(searchOtherName.body.data.leads.length, 0);

    const searchOtherPhone = await request(app)
      .get('/api/leads?search=9811122233')
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(searchOtherPhone.status, 200);
    assert.equal(searchOtherPhone.body.data.leads.length, 0);

    // Sales filtering by another user or unassigned -> 0 results
    const filterOther = await request(app)
      .get(`/api/leads?assignedTo=${salesUser2._id}`)
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(filterOther.status, 200);
    assert.equal(filterOther.body.data.leads.length, 0);

    const filterUnassigned = await request(app)
      .get('/api/leads?assignedTo=unassigned')
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(filterUnassigned.status, 200);
    assert.equal(filterUnassigned.body.data.leads.length, 0);

    // Sales searching own lead -> returns 1
    const searchOwn = await request(app)
      .get('/api/leads?search=alice')
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(searchOwn.status, 200);
    assert.equal(searchOwn.body.data.leads.length, 1);
  });

  it('rejects invalid ObjectId, enum, date range, limit > 100, and unknown params with 400', async () => {
    const invalidCases = [
      '/api/leads?source=bad-id',
      '/api/leads?stage=bad-id',
      '/api/leads?assignedTo=not-valid',
      '/api/leads?createdVia=invalid_enum',
      '/api/leads?sort=email',
      '/api/leads?order=up',
      '/api/leads?createdFrom=2026-02-30',
      '/api/leads?createdFrom=2026-12-05&createdTo=2026-12-01',
      '/api/leads?limit=101',
      '/api/leads?unknownParam=123',
    ];

    for (const url of invalidCases) {
      const res = await request(app).get(url).set('Authorization', `Bearer ${adminToken}`);
      assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}`);
    }
  });
});
