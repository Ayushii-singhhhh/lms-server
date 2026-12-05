const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module5_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const Lead = require('../models/Lead');
const { seedMasterData } = require('../db/seedMasterData');
const { backfillAssignment } = require('../db/backfillAssignment');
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

describe('Module 5: Lead Assignment & Sales Visibility', () => {
  let adminToken;
  let managerToken;
  let sales1Token;
  let sales2Token;
  let adminUser;
  let managerUser;
  let sales1User;
  let sales2User;
  let inactiveUser;
  let defaultSource;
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
      { name: 'Admin', email: 'admin5@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Manager', email: 'manager5@test.local', passwordHash, role: 'manager', isActive: true },
      { name: 'Sales One', email: 'sales5a@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Two', email: 'sales5b@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Inactive Sales', email: 'inactive5@test.local', passwordHash, role: 'sales', isActive: false },
    ]);
    [adminUser, managerUser, sales1User, sales2User, inactiveUser] = users;

    await seedMasterData({ connect: false });
    defaultSource = await LeadSource.findOne({ name: 'Website' });
    contactedStage = await LeadStage.findOne({ name: 'Contacted' });

    const [aRes, mRes, s1Res, s2Res] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin5@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'manager5@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales5a@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales5b@test.local', password: 'TestPass123!' }),
    ]);

    adminToken = aRes.body.data.token;
    managerToken = mRes.body.data.token;
    sales1Token = s1Res.body.data.token;
    sales2Token = s2Res.body.data.token;
  });

  it('sets assignedAt and assignedBy on create when assignedTo is present, and null when unassigned', async () => {
    const unassignedRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Unassigned Lead', phone: '9800010001', source: String(defaultSource._id) });
    assert.equal(unassignedRes.status, 201);
    assert.equal(unassignedRes.body.data.lead.assignedTo, null);
    assert.equal(unassignedRes.body.data.lead.assignedAt, null);
    assert.equal(unassignedRes.body.data.lead.assignedBy, null);

    const assignedRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Assigned Lead',
        phone: '9800010002',
        source: String(defaultSource._id),
        assignedTo: String(sales1User._id),
      });
    assert.equal(assignedRes.status, 201);
    assert.ok(assignedRes.body.data.lead.assignedAt);
    assert.equal(assignedRes.body.data.lead.assignedBy.id, String(adminUser._id));

    // POST /api/leads with admin or inactive user as assignedTo -> 400
    const adminAssignPost = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bad Admin Assign',
        phone: '9800010003',
        source: String(defaultSource._id),
        assignedTo: String(adminUser._id),
      });
    assert.equal(adminAssignPost.status, 400);

    const inactiveAssignPost = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bad Inactive Assign',
        phone: '9800010004',
        source: String(defaultSource._id),
        assignedTo: String(inactiveUser._id),
      });
    assert.equal(inactiveAssignPost.status, 400);
  });

  it('handles PATCH /api/leads/:id/assign: assign, same-user no-op, unassign, and validation/RBAC errors', async () => {
    const createRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Lead A', phone: '9800020001', source: String(defaultSource._id) });
    const leadId = createRes.body.data.lead.id;

    // Sales gets 403
    const salesAssign = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ assignedTo: String(sales1User._id) });
    assert.equal(salesAssign.status, 403);

    // Assign to admin -> 400
    const adminAssign = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(adminUser._id) });
    assert.equal(adminAssign.status, 400);

    // Assign to inactive user -> 400
    const inactiveAssign = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(inactiveUser._id) });
    assert.equal(inactiveAssign.status, 400);

    // Manager assigns to sales1 -> 200
    const assignRes = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ assignedTo: String(sales1User._id) });
    assert.equal(assignRes.status, 200);
    assert.equal(assignRes.body.data.lead.assignedTo.id, String(sales1User._id));
    assert.equal(assignRes.body.data.lead.assignedBy.id, String(managerUser._id));
    const firstAssignedAt = assignRes.body.data.lead.assignedAt;
    assert.ok(firstAssignedAt);

    // Same-user no-op -> 200 and assignedAt unchanged
    await new Promise((r) => setTimeout(r, 20));
    const noopRes = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales1User._id) });
    assert.equal(noopRes.status, 200);
    assert.equal(noopRes.body.data.lead.assignedAt, firstAssignedAt);
    assert.equal(noopRes.body.data.lead.assignedBy.id, String(managerUser._id));

    // Unassign -> 200, clears assignedTo/assignedAt/assignedBy
    const unassignRes = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: null });
    assert.equal(unassignRes.status, 200);
    assert.equal(unassignRes.body.data.lead.assignedTo, null);
    assert.equal(unassignRes.body.data.lead.assignedAt, null);
    assert.equal(unassignRes.body.data.lead.assignedBy, null);

    // Soft-deleted lead -> 404
    await request(app).delete(`/api/leads/${leadId}`).set('Authorization', `Bearer ${adminToken}`);
    const deletedAssign = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales1User._id) });
    assert.equal(deletedAssign.status, 404);
  });

  it('hides reassigned lead from creator sales user across list, get, put, and stage change', async () => {
    // Sales1 creates a lead (auto-assigned to sales1)
    const createRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ name: 'Sales1 Created', phone: '9800030001', source: String(defaultSource._id) });
    assert.equal(createRes.status, 201);
    const leadId = createRes.body.data.lead.id;

    // Admin reassigns it to sales2
    const reassignRes = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales2User._id) });
    assert.equal(reassignRes.status, 200);

    // Creator sales1 gets 404 on GET, PUT, PATCH stage, and 0 in list
    assert.equal(
      (await request(app).get(`/api/leads/${leadId}`).set('Authorization', `Bearer ${sales1Token}`)).status,
      404
    );
    assert.equal(
      (
        await request(app)
          .put(`/api/leads/${leadId}`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ name: 'Updated' })
      ).status,
      404
    );
    assert.equal(
      (
        await request(app)
          .patch(`/api/leads/${leadId}/stage`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ stage: String(contactedStage._id) })
      ).status,
      404
    );
    const sales1List = await request(app)
      .get('/api/leads')
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(sales1List.body.data.leads.length, 0);

    // New owner sales2 can see it
    const sales2Get = await request(app)
      .get(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${sales2Token}`);
    assert.equal(sales2Get.status, 200);
  });

  it('executes bulk-assign transactionally (all-or-nothing), skips already-assigned in updatedCount, and enforces limits', async () => {
    const l1 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Bulk 1',
          phone: '9800040001',
          source: String(defaultSource._id),
          assignedTo: String(sales1User._id),
        })
    ).body.data.lead;
    const l2 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Bulk 2', phone: '9800040002', source: String(defaultSource._id) })
    ).body.data.lead;
    const l3 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Bulk 3', phone: '9800040003', source: String(defaultSource._id) })
    ).body.data.lead;

    // Sales gets 403
    const salesBulk = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ leadIds: [l2.id], assignedTo: String(sales1User._id) });
    assert.equal(salesBulk.status, 403);

    // > 100 IDs -> 400
    const tooManyIds = Array.from({ length: 101 }, () => String(new mongoose.Types.ObjectId()));
    const limitRes = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadIds: tooManyIds, assignedTo: String(sales1User._id) });
    assert.equal(limitRes.status, 400);

    // Duplicate IDs -> 400
    const dupRes = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadIds: [l2.id, l2.id], assignedTo: String(sales1User._id) });
    assert.equal(dupRes.status, 400);

    // All-or-nothing: 1 non-existent ID -> 404 and l2 remains unassigned
    const badBulk = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        leadIds: [l2.id, String(new mongoose.Types.ObjectId())],
        assignedTo: String(sales1User._id),
      });
    assert.equal(badBulk.status, 404);
    const l2Check = await Lead.findById(l2.id);
    assert.equal(l2Check.assignedTo, null);

    // Bulk assign [l1, l2, l3] to sales1: l1 already assigned to sales1 -> matchedCount 3, updatedCount 2
    await new Promise((r) => setTimeout(r, 20));
    const bulkRes = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ leadIds: [l1.id, l2.id, l3.id], assignedTo: String(sales1User._id) });
    assert.equal(bulkRes.status, 200);
    assert.equal(bulkRes.body.data.matchedCount, 3);
    assert.equal(bulkRes.body.data.updatedCount, 2);

    const l1After = await Lead.findById(l1.id);
    assert.equal(l1After.assignedAt.toISOString(), l1.assignedAt);
    assert.equal(String(l1After.assignedBy), String(adminUser._id));

    const l2After = await Lead.findById(l2.id);
    assert.equal(String(l2After.assignedTo), String(sales1User._id));
    assert.equal(String(l2After.assignedBy), String(managerUser._id));
  });

  it('backfills legacy assigned leads idempotently via backfillAssignment', async () => {
    const legacy = await Lead.create({
      name: 'Legacy Lead',
      phone: '9800050001',
      phoneNormalized: '9800050001',
      source: defaultSource._id,
      stage: contactedStage._id,
      assignedTo: sales1User._id,
      assignedAt: null,
      assignedBy: null,
      createdBy: adminUser._id,
    });

    const firstRun = await backfillAssignment({ connect: false });
    assert.equal(firstRun.updatedCount, 1);

    const updated = await Lead.findById(legacy._id);
    assert.equal(updated.assignedAt.toISOString(), updated.createdAt.toISOString());
    assert.equal(String(updated.assignedBy), String(adminUser._id));

    const secondRun = await backfillAssignment({ connect: false });
    assert.equal(secondRun.updatedCount, 0);
  });
});
