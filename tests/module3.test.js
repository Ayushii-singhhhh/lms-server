const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module3_suite';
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

describe('Module 3: Lead CRUD', () => {
  let adminToken;
  let managerToken;
  let salesToken;
  let salesUser;
  let otherSalesUser;
  let defaultSource;
  let defaultStage;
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
    const createdUsers = await User.insertMany([
      { name: 'Admin', email: 'admin3@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Manager', email: 'manager3@test.local', passwordHash, role: 'manager', isActive: true },
      { name: 'Sales One', email: 'sales3@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Two', email: 'sales3b@test.local', passwordHash, role: 'sales', isActive: true },
    ]);
    salesUser = createdUsers[2];
    otherSalesUser = createdUsers[3];

    await seedMasterData({ connect: false });
    defaultSource = await LeadSource.findOne({ name: 'Website' });
    defaultStage = await LeadStage.findOne({ isDefault: true });
    contactedStage = await LeadStage.findOne({ name: 'Contacted' });

    const [aRes, mRes, sRes] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin3@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'manager3@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales3@test.local', password: 'TestPass123!' }),
    ]);

    adminToken = aRes.body.data.token;
    managerToken = mRes.body.data.token;
    salesToken = sRes.body.data.token;
  });

  it('creates lead with default stage, stageChangedAt, phoneNormalized, and safe user population', async () => {
    const res = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rahul Verma',
        phone: '+91 98765-43210',
        email: 'RAHUL@Example.com',
        company: 'Acme Corp',
        city: 'Pune',
        notes: 'Interested in enterprise plan',
        source: String(defaultSource._id),
        assignedTo: String(salesUser._id),
        utmSource: 'google',
        createdVia: 'google_ads',
      });

    assert.equal(res.status, 201);
    const lead = res.body.data.lead;
    assert.equal(lead.phoneNormalized, '9876543210');
    assert.equal(lead.email, 'rahul@example.com');
    assert.equal(lead.stage.id, String(defaultStage._id));
    assert.equal(lead.source.id, String(defaultSource._id));
    assert.ok(lead.stageChangedAt);
    assert.equal(lead.assignedTo.id, String(salesUser._id));
    assert.equal(lead.assignedTo.passwordHash, undefined);
    assert.equal(lead.createdBy.passwordHash, undefined);
    assert.equal(lead.utmSource, 'google');
    assert.equal(lead.createdVia, 'google_ads');
  });

  it('blocks sales from sending assignedTo on POST (400) and auto-assigns to self when omitted', async () => {
    const badSalesPost = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${salesToken}`)
      .send({
        name: 'Blocked Assign',
        phone: '9876500001',
        source: String(defaultSource._id),
        assignedTo: String(otherSalesUser._id),
      });
    assert.equal(badSalesPost.status, 400);

    const goodSalesPost = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${salesToken}`)
      .send({
        name: 'Sales Own Lead',
        phone: '9876500002',
        source: String(defaultSource._id),
      });
    assert.equal(goodSalesPost.status, 201);
    assert.equal(goodSalesPost.body.data.lead.assignedTo.id, String(salesUser._id));
  });

  it('validates phone digit count (10-15), inactive source/stage (400), and invalid ObjectId (400)', async () => {
    const shortPhone = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Short', phone: '12345', source: String(defaultSource._id) });
    assert.equal(shortPhone.status, 400);

    const longPhone = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Long', phone: '1234567890123456', source: String(defaultSource._id) });
    assert.equal(longPhone.status, 400);

    const inactiveSrc = await LeadSource.create({ name: 'Inactive Src', isActive: false, sortOrder: 99 });
    const badSrcRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test', phone: '9876500003', source: String(inactiveSrc._id) });
    assert.equal(badSrcRes.status, 400);

    const inactiveStg = await LeadStage.create({
      name: 'Inactive Stg',
      isActive: false,
      sortOrder: 99,
      type: 'open',
    });
    const badStgRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Test',
        phone: '9876500004',
        source: String(defaultSource._id),
        stage: String(inactiveStg._id),
      });
    assert.equal(badStgRes.status, 400);

    const badIdGet = await request(app)
      .get('/api/leads/not-an-object-id')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(badIdGet.status, 400);
  });

  it('enforces 409 duplicate phone/email with role-based details privacy', async () => {
    await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Existing Lead',
        phone: '+91 98111 22233',
        email: 'dup@company.com',
        source: String(defaultSource._id),
        assignedTo: String(otherSalesUser._id),
      });

    // Admin gets existingLead id & name on duplicate phone (different format)
    const adminDupPhone = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Another',
        phone: '9811122233',
        source: String(defaultSource._id),
      });
    assert.equal(adminDupPhone.status, 409);
    assert.equal(adminDupPhone.body.data.existingLead.name, 'Existing Lead');
    assert.ok(adminDupPhone.body.data.existingLead.id);

    // Sales gets generic 409 with data: null on duplicate email (case-insensitive)
    const salesDupEmail = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${salesToken}`)
      .send({
        name: 'Sales Dup',
        phone: '9822233344',
        email: 'DUP@COMPANY.COM',
        source: String(defaultSource._id),
      });
    assert.equal(salesDupEmail.status, 409);
    assert.equal(salesDupEmail.body.data, null);
  });

  it('handles PUT updates: allows own phone/email, blocks other phone 409, and rejects attribution/stage/source/assignedTo (400)', async () => {
    const l1 = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Lead One',
        phone: '9800000001',
        email: 'one@test.com',
        source: String(defaultSource._id),
      });
    const lead1Id = l1.body.data.lead.id;

    await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Lead Two',
        phone: '9800000002',
        email: 'two@test.com',
        source: String(defaultSource._id),
      });

    // Edit Lead One keeping its own phone & email -> 200
    const selfEdit = await request(app)
      .put(`/api/leads/${lead1Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Lead One Updated',
        phone: '+91 9800000001',
        email: 'ONE@test.com',
        city: 'Delhi',
      });
    assert.equal(selfEdit.status, 200);
    assert.equal(selfEdit.body.data.lead.name, 'Lead One Updated');

    // Edit Lead One with Lead Two's phone -> 409
    const dupEdit = await request(app)
      .put(`/api/leads/${lead1Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ phone: '9800000002' });
    assert.equal(dupEdit.status, 409);

    // Reject attribution fields and stage/source/assignedTo on PUT -> 400
    for (const forbiddenBody of [
      { utmSource: 'fb' },
      { createdVia: 'import' },
      { firstTouch: { a: 1 } },
      { stage: String(contactedStage._id) },
      { source: String(defaultSource._id) },
      { assignedTo: String(salesUser._id) },
    ]) {
      const badPut = await request(app)
        .put(`/api/leads/${lead1Id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send(forbiddenBody);
      assert.equal(badPut.status, 400);
    }
  });

  it('updates stage + stageChangedAt, preserves deactivated source/stage in populate, and enforces sales ownership + soft delete', async () => {
    const otherLeadRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Other Sales Lead',
        phone: '9833344455',
        email: 'reusable@test.com',
        source: String(defaultSource._id),
        assignedTo: String(otherSalesUser._id),
      });
    const otherLeadId = otherLeadRes.body.data.lead.id;
    const initialChangedAt = new Date(otherLeadRes.body.data.lead.stageChangedAt).getTime();

    // Sales cannot GET, PUT, or PATCH stage of another user's lead -> 404
    assert.equal(
      (await request(app).get(`/api/leads/${otherLeadId}`).set('Authorization', `Bearer ${salesToken}`)).status,
      404
    );
    assert.equal(
      (
        await request(app)
          .put(`/api/leads/${otherLeadId}`)
          .set('Authorization', `Bearer ${salesToken}`)
          .send({ name: 'Hack' })
      ).status,
      404
    );
    assert.equal(
      (
        await request(app)
          .patch(`/api/leads/${otherLeadId}/stage`)
          .set('Authorization', `Bearer ${salesToken}`)
          .send({ stage: String(contactedStage._id) })
      ).status,
      404
    );

    // Admin changes stage -> stageChangedAt updates
    const stageRes = await request(app)
      .patch(`/api/leads/${otherLeadId}/stage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stage: String(contactedStage._id) });
    assert.equal(stageRes.status, 200);
    assert.equal(stageRes.body.data.lead.stage.name, 'Contacted');
    assert.ok(new Date(stageRes.body.data.lead.stageChangedAt).getTime() >= initialChangedAt);

    // Deactivate source -> GET lead still shows source name in populate
    await request(app)
      .patch(`/api/lead-sources/${defaultSource._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });

    const getAfterDeact = await request(app)
      .get(`/api/leads/${otherLeadId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    assert.equal(getAfterDeact.status, 200);
    assert.equal(getAfterDeact.body.data.lead.source.name, 'Website');

    // Sales cannot DELETE -> 403
    const salesDel = await request(app)
      .delete(`/api/leads/${otherLeadId}`)
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(salesDel.status, 403);

    // Manager soft deletes -> 200
    const mgrDel = await request(app)
      .delete(`/api/leads/${otherLeadId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    assert.equal(mgrDel.status, 200);

    // Soft deleted lead returns 404 on GET
    const getDeleted = await request(app)
      .get(`/api/leads/${otherLeadId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(getDeleted.status, 404);

    // Re-activate source and recreate lead with same phone & email -> 201
    await request(app)
      .patch(`/api/lead-sources/${defaultSource._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true });

    const recreateRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Recreated Lead',
        phone: '9833344455',
        email: 'reusable@test.com',
        source: String(defaultSource._id),
      });
    assert.equal(recreateRes.status, 201);
  });
});
