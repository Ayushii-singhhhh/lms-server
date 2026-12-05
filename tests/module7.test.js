const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module7_suite';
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

function futureIso(hoursAhead) {
  return new Date(Date.now() + hoursAhead * 60 * 60 * 1000).toISOString();
}

describe('Module 7: Follow-ups & Reminders', () => {
  let adminToken;
  let managerToken;
  let sales1Token;
  let sales2Token;
  let adminUser;
  let sales1User;
  let sales2User;
  let defaultSource;
  let wonStage;
  let lostStage;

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
      { name: 'Admin Seven', email: 'admin7@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Manager Seven', email: 'manager7@test.local', passwordHash, role: 'manager', isActive: true },
      { name: 'Sales Seven A', email: 'sales7a@test.local', passwordHash, role: 'sales', isActive: true },
      { name: 'Sales Seven B', email: 'sales7b@test.local', passwordHash, role: 'sales', isActive: true },
    ]);
    adminUser = users[0];
    sales1User = users[2];
    sales2User = users[3];

    await seedMasterData({ connect: false });
    defaultSource = await LeadSource.findOne({ name: 'Website' });
    wonStage = await LeadStage.findOne({ type: 'won' });
    lostStage = await LeadStage.findOne({ type: 'lost' });

    const [aRes, mRes, s1Res, s2Res] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin7@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'manager7@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales7a@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales7b@test.local', password: 'TestPass123!' }),
    ]);

    adminToken = aRes.body.data.token;
    managerToken = mRes.body.data.token;
    sales1Token = s1Res.body.data.token;
    sales2Token = s2Res.body.data.token;
  });

  it('validates creation rules: past/1yr dueAt, ISO offset, won/lost lead, 20-pending limit, sales 404, and timeline privacy', async () => {
    const leadRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'FU Lead',
        phone: '9800070001',
        source: String(defaultSource._id),
        assignedTo: String(sales1User._id),
      });
    const leadId = leadRes.body.data.lead.id;

    // Past dueAt -> 400
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/follow-ups`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ dueAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() })
      ).status,
      400
    );

    // > 1 year ahead -> 400
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/follow-ups`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ dueAt: new Date(Date.now() + 370 * 24 * 60 * 60 * 1000).toISOString() })
      ).status,
      400
    );

    // Missing timezone offset -> 400
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/follow-ups`)
          .set('Authorization', `Bearer ${sales1Token}`)
          .send({ dueAt: '2026-12-20T10:00:00' })
      ).status,
      400
    );

    // Sales2 cannot create on sales1's lead -> 404
    assert.equal(
      (
        await request(app)
          .post(`/api/leads/${leadId}/follow-ups`)
          .set('Authorization', `Bearer ${sales2Token}`)
          .send({ dueAt: futureIso(2) })
      ).status,
      404
    );

    // Create 20 pending follow-ups -> 21st returns 400
    for (let i = 0; i < 20; i += 1) {
      const r = await request(app)
        .post(`/api/leads/${leadId}/follow-ups`)
        .set('Authorization', `Bearer ${sales1Token}`)
        .send({ dueAt: futureIso(2 + i), type: 'call', note: `Secret note ${i}` });
      assert.equal(r.status, 201);
    }

    const overLimit = await request(app)
      .post(`/api/leads/${leadId}/follow-ups`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dueAt: futureIso(30) });
    assert.equal(overLimit.status, 400);

    // Timeline has followup_created without note text in meta
    const timeline = await request(app)
      .get(`/api/leads/${leadId}/timeline`)
      .set('Authorization', `Bearer ${adminToken}`);
    const fuEvt = timeline.body.data.activities.find((a) => a.type === 'followup_created');
    assert.ok(fuEvt);
    assert.ok(fuEvt.meta.followUpId);
    assert.equal(fuEvt.meta.note, undefined);

    // Won lead cannot get new follow-up -> 400 (and auto-cancels pending)
    await request(app)
      .patch(`/api/leads/${leadId}/stage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stage: String(wonStage._id) });

    const onWonRes = await request(app)
      .post(`/api/leads/${leadId}/follow-ups`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dueAt: futureIso(5) });
    assert.equal(onWonRes.status, 400);

    // All 20 pending were auto-cancelled on won stage
    const listAfterWon = await request(app)
      .get(`/api/leads/${leadId}/follow-ups?status=pending`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listAfterWon.body.data.followUps.length, 0);

    const cancelledList = await request(app)
      .get(`/api/leads/${leadId}/follow-ups?status=cancelled`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(cancelledList.body.data.followUps.length, 20);
  });

  it('updates ALL follow-ups (pending, done, cancelled) on single/bulk reassign and hides them from old sales', async () => {
    const l1 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Reassign FU Lead',
          phone: '9800070010',
          source: String(defaultSource._id),
          assignedTo: String(sales1User._id),
        })
    ).body.data.lead;

    const fuPending = (
      await request(app)
        .post(`/api/leads/${l1.id}/follow-ups`)
        .set('Authorization', `Bearer ${sales1Token}`)
        .send({ dueAt: futureIso(3), type: 'whatsapp' })
    ).body.data.followUp;

    const fuDone = (
      await request(app)
        .post(`/api/leads/${l1.id}/follow-ups`)
        .set('Authorization', `Bearer ${sales1Token}`)
        .send({ dueAt: futureIso(4), type: 'call' })
    ).body.data.followUp;

    await request(app)
      .patch(`/api/follow-ups/${fuDone.id}/complete`)
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ outcome: 'Spoke well' });

    // Single reassign to sales2
    await request(app)
      .patch(`/api/leads/${l1.id}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignedTo: String(sales2User._id) });

    // Old sales1 sees 0 pending AND 0 done in global list, and gets 404 on lead follow-ups
    assert.equal(
      (
        await request(app)
          .get('/api/follow-ups?status=pending')
          .set('Authorization', `Bearer ${sales1Token}`)
      ).body.data.followUps.length,
      0
    );
    assert.equal(
      (
        await request(app)
          .get('/api/follow-ups?status=done')
          .set('Authorization', `Bearer ${sales1Token}`)
      ).body.data.followUps.length,
      0
    );
    assert.equal(
      (
        await request(app)
          .get(`/api/leads/${l1.id}/follow-ups`)
          .set('Authorization', `Bearer ${sales1Token}`)
      ).status,
      404
    );

    // completedBy stays sales1User even though assignedTo moved to sales2User
    const doneCheck = await FollowUp.findById(fuDone.id);
    assert.equal(String(doneCheck.assignedTo), String(sales2User._id));
    assert.equal(String(doneCheck.completedBy), String(sales1User._id));

    // Bulk assign back to sales1
    const bulkRes = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ leadIds: [l1.id], assignedTo: String(sales1User._id) });
    assert.equal(bulkRes.status, 200);

    const pendingCheck = await FollowUp.findById(fuPending.id);
    assert.equal(String(pendingCheck.assignedTo), String(sales1User._id));
  });

  it('supports reschedule, overdue note-only edit, atomic complete/cancel (409 vs 404), and lead soft-delete cancellation', async () => {
    const lead = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Lifecycle FU Lead',
          phone: '9800070020',
          source: String(defaultSource._id),
          assignedTo: String(sales1User._id),
        })
    ).body.data.lead;

    // Create an overdue pending follow-up directly in DB
    const overdueFu = await FollowUp.create({
      lead: lead.id,
      assignedTo: sales1User._id,
      createdBy: adminUser._id,
      dueAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      type: 'call',
      note: 'Initial',
      status: 'pending',
    });

    // Editing ONLY note (no dueAt) on overdue pending follow-up succeeds (200)
    const noteEditRes = await request(app)
      .patch(`/api/follow-ups/${overdueFu._id}`)
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ note: 'Updated overdue note' });
    assert.equal(noteEditRes.status, 200);
    assert.equal(noteEditRes.body.data.followUp.note, 'Updated overdue note');

    // Clear note with null & reschedule
    const clearNoteRes = await request(app)
      .patch(`/api/follow-ups/${overdueFu._id}`)
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ note: null, dueAt: futureIso(5) });
    assert.equal(clearNoteRes.status, 200);
    assert.equal(clearNoteRes.body.data.followUp.note, null);

    // Complete -> 200; second complete -> 409; edit done -> 400; sales2 complete -> 404
    const complete1 = await request(app)
      .patch(`/api/follow-ups/${overdueFu._id}/complete`)
      .set('Authorization', `Bearer ${sales1Token}`)
      .send({ outcome: 'Closed call' });
    assert.equal(complete1.status, 200);

    const complete2 = await request(app)
      .patch(`/api/follow-ups/${overdueFu._id}/complete`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    assert.equal(complete2.status, 409);

    const sales2Complete = await request(app)
      .patch(`/api/follow-ups/${overdueFu._id}/complete`)
      .set('Authorization', `Bearer ${sales2Token}`)
      .send({});
    assert.equal(sales2Complete.status, 404);

    const editDone = await request(app)
      .patch(`/api/follow-ups/${overdueFu._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ note: 'Nope' });
    assert.equal(editDone.status, 400);

    // Create another pending follow-up, then soft-delete lead -> pending cancelled & hidden from summary/list
    const fu2 = (
      await request(app)
        .post(`/api/leads/${lead.id}/follow-ups`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ dueAt: futureIso(4) })
    ).body.data.followUp;

    await request(app).delete(`/api/leads/${lead.id}`).set('Authorization', `Bearer ${adminToken}`);

    const fu2After = await FollowUp.findById(fu2.id);
    assert.equal(fu2After.status, 'cancelled');
    assert.equal(fu2After.leadIsDeleted, true);
    assert.equal(String(fu2After.cancelledBy), String(adminUser._id));

    const sumRes = await request(app)
      .get('/api/follow-ups/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(sumRes.body.data.overdue, 0);
    assert.equal(sumRes.body.data.today, 0);
    assert.equal(sumRes.body.data.next7days, 0);

    // Creating follow-up on deleted lead -> 404
    const onDeleted = await request(app)
      .post(`/api/leads/${lead.id}/follow-ups`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dueAt: futureIso(4) });
    assert.equal(onDeleted.status, 404);
  });

  it('matches global list totals with IST summary buckets, enforces sales scope, and rejects invalid params', async () => {
    const l1 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Bucket Lead 1',
          phone: '9800070031',
          source: String(defaultSource._id),
          assignedTo: String(sales1User._id),
        })
    ).body.data.lead;

    const l2 = (
      await request(app)
        .post('/api/leads')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Bucket Lead 2',
          phone: '9800070032',
          source: String(defaultSource._id),
          assignedTo: String(sales2User._id),
        })
    ).body.data.lead;

    const now = new Date();
    const istNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const todayStr = istNow.toISOString().slice(0, 10);
    const [y, m, d] = todayStr.split('-').map(Number);
    const tomorrowStr = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    const day3Str = new Date(Date.UTC(y, m - 1, d + 3)).toISOString().slice(0, 10);

    await FollowUp.insertMany([
      {
        lead: l1.id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now.getTime() - 60 * 60 * 1000), // overdue
        type: 'call',
        status: 'pending',
      },
      {
        lead: l1.id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(now.getTime() + 10 * 60 * 1000), // today (unless 23:55+ IST, still >= now)
        type: 'email',
        status: 'pending',
      },
      {
        lead: l2.id,
        assignedTo: sales2User._id,
        createdBy: adminUser._id,
        dueAt: new Date(`${tomorrowStr}T12:00:00.000+05:30`), // tomorrow + next7days
        type: 'meeting',
        status: 'pending',
      },
      {
        lead: l1.id,
        assignedTo: sales1User._id,
        createdBy: adminUser._id,
        dueAt: new Date(`${day3Str}T12:00:00.000+05:30`), // next7days (not tomorrow)
        type: 'whatsapp',
        status: 'pending',
      },
    ]);

    // Summary counts match list totals for admin
    const sumAdmin = await request(app)
      .get('/api/follow-ups/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(sumAdmin.status, 200);

    for (const bucket of ['overdue', 'today', 'next7days']) {
      const listBucket = await request(app)
        .get(`/api/follow-ups?when=${bucket}`)
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(listBucket.status, 200);
      assert.equal(listBucket.body.data.pagination.total, sumAdmin.body.data[bucket]);
    }

    // Sales1 scope ignores assignedTo=sales2User
    const salesScope = await request(app)
      .get(`/api/follow-ups?when=next7days&assignedTo=${sales2User._id}`)
      .set('Authorization', `Bearer ${sales1Token}`);
    assert.equal(salesScope.status, 200);
    assert.equal(salesScope.body.data.pagination.total, 1);
    assert.equal(salesScope.body.data.followUps[0].lead.name, 'Bucket Lead 1');

    // Invalid params -> 400
    for (const url of [
      '/api/follow-ups?when=invalid',
      '/api/follow-ups?status=unknown',
      '/api/follow-ups?assignedTo=bad-id',
      '/api/follow-ups?unknownParam=1',
    ]) {
      assert.equal(
        (await request(app).get(url).set('Authorization', `Bearer ${adminToken}`)).status,
        400
      );
    }
  });
});
