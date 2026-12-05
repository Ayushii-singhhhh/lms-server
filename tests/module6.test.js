const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module6_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const { seedMasterData } = require('../db/seedMasterData');
const { backfillTimeline } = require('../db/backfillTimeline');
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

describe('Module 6: Lead Notes & Activity Timeline', () => {
  let adminToken;
  let managerToken;
  let sales1Token;
  let sales2Token;
  let adminUser;
  let sales1User;
  let sales2User;
  let defaultSource;
  let newStage;
  let contactedStage;

  before(async () => {
    await connectDB(env.mongodbTestUri);
    await Promise.all([
      LeadSource.syncIndexes(),
      LeadStage.syncIndexes(),
      Lead.syncIndexes(),
      LeadActivity.syncIndexes(),
    ]);
  });

  after(async () => {
    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
      Lead.deleteMany({}),
      LeadActivity.deleteMany({}),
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
    ]);

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    const users = await User.insertMany([
      { name: 'Admin Six', email: 'admin6@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Manager Six', email: 'manager6@test.local', passwordHash, role: 'manager', isActive: true },
      { name: 'Sales Six A', email: 'sales6a@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Six B', email: 'sales6b@test.local', passwordHash, role: 'sales', isActive: true },
    ]);
    adminUser = users[0];
    sales1User = users[2];
    sales2User = users[3];

    await seedMasterData({ connect: false });
    defaultSource = await LeadSource.findOne({ name: 'Website' });
    newStage = await LeadStage.findOne({ name: 'New' });
    contactedStage = await LeadStage.findOne({ name: 'Contacted' });

    const [aRes, mRes, s1Res, s2Res] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin6@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'manager6@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales6a@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales6b@test.local', password: 'TestPass123!' }),
    ]);

    adminToken = aRes.body.data.token;
    managerToken = mRes.body.data.token;
    sales1Token = s1Res.body.data.token;
    sales2Token = s2Res.body.data.token;
  });

  it('adds notes, validates text/meta/ObjectId, paginates timeline newest-first, and soft-deletes notes', async () => {
    const createRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Timeline Lead',
        phone: '9800060001',
        source: String(defaultSource._id),
        assignedTo: String(sales1User._id),
      });
    const leadId = createRes.body.data.lead.id;

    // Validation: empty, >2000 chars, meta in body, invalid ObjectId
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/notes`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ text: '   ' })
      ).status,
      400
    );
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/notes`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ text: 'a'.repeat(2001) })
      ).status,
      400
    );
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/notes`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ text: 'Valid', meta: { hack: true } })
      ).status,
      400
    );
    assert.equal(
      (
        await request(app)
          .get('/api/leads/bad-id/timeline')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status,
      400
    );

    // Add 2 notes (raw text preserved, meta null)
    const note1 = await request(app)
      .post(`/api/leads/${leadId}/notes`)
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ text: '<b>Called</b> & left voicemail' });
    assert.equal(note1.status, 201);
    assert.equal(note1.body.data.activity.text, '<b>Called</b> & left voicemail');
    assert.equal(note1.body.data.activity.meta, null);
    assert.equal(note1.body.data.activity.actor.name, 'Sales Six A');
    assert.equal(note1.body.data.activity.actor.role, 'sales');
    assert.equal(note1.body.data.activity.actor.email, undefined);

    const note2 = await request(app)
      .post(`/api/leads/${leadId}/notes`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ text: 'Second note' });
    assert.equal(note2.status, 201);
    const note2Id = note2.body.data.activity.id;

    // Timeline newest first + pagination (total: lead_created + assigned + note1 + note2 = 4)
    const page1 = await request(app)
      .get(`/api/leads/${leadId}/timeline?page=1&limit=2`)
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(page1.status, 200);
    assert.equal(page1.body.data.pagination.total, 4);
    assert.equal(page1.body.data.pagination.totalPages, 2);
    assert.equal(page1.body.data.activities.length, 2);
    assert.equal(page1.body.data.activities[0].text, 'Second note');

    // Sales cannot delete note -> 403
    const salesDel = await request(app)
      .delete(`/api/leads/${leadId}/notes/${note2Id}`)
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(salesDel.status, 403);

    // Note from another lead -> 404
    const otherLead = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Other', phone: '9800060002', source: String(defaultSource._id) });
    const wrongLeadDel = await request(app)
      .delete(`/api/leads/${otherLead.body.data.lead.id}/notes/${note2Id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(wrongLeadDel.status, 404);

    // Manager deletes note2 -> 200 and excluded from timeline
    const mgrDel = await request(app)
      .delete(`/api/leads/${leadId}/notes/${note2Id}`)
      .set('Authorization', `Bearer ${managerToken}`);
    assert.equal(mgrDel.status, 200);

    const afterDel = await request(app)
      .get(`/api/leads/${leadId}/timeline`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(afterDel.body.data.pagination.total, 3);
    assert.equal(
      afterDel.body.data.activities.some((a) => a.id === note2Id),
      false
    );
  });

  it('records activities for update, stage change, assign/unassign, delete, skips no-ops, and enforces sales 404 after reassign', async () => {
    const createRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({
        name: 'Event Lead',
        phone: '9800060010',
        city: 'Pune',
        source: String(defaultSource._id),
      });
    const leadId = createRes.body.data.lead.id;

    // Sales2 cannot add note or view timeline -> 404
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/notes`)
          .set('Authorization', `Bearer ${sales2Token}`)
          .send({ text: 'Nope' })
      ).status,
      404
    );
    assert.equal(
      (
        await request(app)
          .get(`/api/leads/${leadId}/timeline`)
          .set('Authorization', `Bearer ${sales2Token}`)
      ).status,
      404
    );

    // No-op PUT (same city) -> no lead_updated activity
    await request(app)
      .put(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ city: 'Pune' });

    // Real PUT (change city & notes) -> lead_updated with changedFields names only
    await request(app)
      .put(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ city: 'Mumbai', notes: 'Secret note' });

    // No-op stage change -> no stage_changed activity
    await request(app)
      .patch(`/api/leads/${leadId}/stage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stage: String(newStage._id) });

    // Real stage change -> stage_changed with snapshot
    await request(app)
      .patch(`/api/leads/${leadId}/stage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stage: String(contactedStage._id) });

    // No-op assign (same sales1) -> no activity
    await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales1User._id) });

    // Reassign to sales2 -> assigned activity; sales1 now gets 404 on notes/timeline
    await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales2User._id) });

    assert.equal(
      (
        await request(app)
          .get(`/api/leads/${leadId}/timeline`)
          .set('Authorization', `Bearer ${sales1Token}`)
      ).status,
      404
    );

    // Unassign -> unassigned activity
    await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: null });

    const timeline = await request(app)
      .get(`/api/leads/${leadId}/timeline`)
      .set('Authorization', `Bearer ${adminToken}`);
    const types = timeline.body.data.activities.map((a) => a.type);
    assert.deepEqual(types, [
      'unassigned',
      'assigned',
      'stage_changed',
      'lead_updated',
      'assigned',
      'lead_created',
    ]);

    const updatedEvt = timeline.body.data.activities.find((a) => a.type === 'lead_updated');
    assert.deepEqual(updatedEvt.meta.changedFields, ['city', 'notes']);
    assert.equal(updatedEvt.meta.city, undefined);

    const stageEvt = timeline.body.data.activities.find((a) => a.type === 'stage_changed');
    assert.equal(stageEvt.meta.fromStageName, 'New');
    assert.equal(stageEvt.meta.toStageName, 'Contacted');

    const reassignEvt = timeline.body.data.activities.filter((a) => a.type === 'assigned')[0];
    assert.equal(reassignEvt.meta.fromUserName, 'Sales Six A');
    assert.equal(reassignEvt.meta.toUserName, 'Sales Six B');

    // Soft delete -> lead_deleted recorded in DB, timeline/notes API return 404
    await request(app).delete(`/api/leads/${leadId}`).set('Authorization', `Bearer ${adminToken}`);
    const deletedEvt = await LeadActivity.findOne({ lead: leadId, type: 'lead_deleted' });
    assert.ok(deletedEvt);
    assert.equal(
      (
        await request(app)
          .get(`/api/leads/${leadId}/timeline`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).status,
      404
    );
  });

  it('writes bulk-assign activities transactionally for changed leads only, and writes none on failure', async () => {
    const l1 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Bulk T1',
          phone: '9800060021',
          source: String(defaultSource._id),
          assignedTo: String(sales1User._id),
        })
    ).body.data.lead;
    const l2 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Bulk T2', phone: '9800060022', source: String(defaultSource._id) })
    ).body.data.lead;

    // Bulk fail (1 invalid ID) -> 0 new assigned activities
    const beforeCount = await LeadActivity.countDocuments({ type: 'assigned' });
    const failBulk = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        leadIds: [l2.id, String(new mongoose.Types.ObjectId())],
        assignedTo: String(sales1User._id),
      });
    assert.equal(failBulk.status, 404);
    assert.equal(await LeadActivity.countDocuments({ type: 'assigned' }), beforeCount);

    // Bulk success [l1, l2] -> sales1: only l2 gets new assigned activity
    const okBulk = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        leadIds: [l1.id, l2.id],
        assignedTo: String(sales1User._id),
      });
    assert.equal(okBulk.status, 200);
    assert.equal(await LeadActivity.countDocuments({ lead: l1.id, type: 'assigned' }), 1);
    assert.equal(await LeadActivity.countDocuments({ lead: l2.id, type: 'assigned' }), 1);
  });

  it('does not fail lead update/stage/assign when activity logging throws', async (t) => {
    const createRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Resilient Lead', phone: '9800060031', source: String(defaultSource._id) });
    const leadId = createRes.body.data.lead.id;

    t.mock.method(LeadActivity, 'create', async () => {
      throw new Error('Simulated DB error in activity');
    });

    const putRes = await request(app)
      .put(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ city: 'Jaipur' });
    assert.equal(putRes.status, 200);

    const stgRes = await request(app)
      .patch(`/api/leads/${leadId}/stage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stage: String(contactedStage._id) });
    assert.equal(stgRes.status, 200);

    const asgRes = await request(app)
      .patch(`/api/leads/${leadId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales1User._id) });
    assert.equal(asgRes.status, 200);
  });

  it('backfills lead_created timeline events idempotently via backfillTimeline', async () => {
    const legacy = await Lead.create({
      name: 'Legacy Timeline Lead',
      phone: '9800060041',
      phoneNormalized: '9800060041',
      source: defaultSource._id,
      stage: newStage._id,
      createdBy: adminUser._id,
    });

    const first = await backfillTimeline({ connect: false });
    assert.equal(first.insertedCount, 1);

    const evt = await LeadActivity.findOne({ lead: legacy._id, type: 'lead_created' });
    assert.ok(evt);
    assert.equal(String(evt.actor), String(adminUser._id));
    assert.equal(evt.createdAt.toISOString(), legacy.createdAt.toISOString());

    const second = await backfillTimeline({ connect: false });
    assert.equal(second.insertedCount, 0);
  });
});
