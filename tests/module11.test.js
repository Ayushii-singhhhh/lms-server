const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module11_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const TEST_SITE_KEY_1 = 'pub_site_key_1_abcdefghijklmnopqrstuvwxyz_32';
const TEST_SITE_KEY_2 = 'pub_site_key_2_abcdefghijklmnopqrstuvwxyz_32';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const FollowUp = require('../models/FollowUp');
const { seedMasterData } = require('../db/seedMasterData');
const { addPublicSources } = require('../db/addPublicSources');
const { backfillTimeline } = require('../db/backfillTimeline');
const {
  resetLoginRateLimiter,
  resetPublicLeadRateLimiters,
} = require('../middleware/rateLimiter');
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

describe('Module 11: Public Website Lead Capture API', () => {
  let adminUser;
  let salesUser;
  let adminToken;
  let defaultStage;

  const originalKeys = [...env.publicSiteKeys];
  const originalOrigins = [...env.publicAllowedOrigins];

  before(async () => {
    assertIsolatedTestDatabase();
    await connectDB(env.mongodbTestUri);
    await Lead.syncIndexes();
    await LeadActivity.syncIndexes();
    await FollowUp.syncIndexes();
    await LeadSource.syncIndexes();
    await LeadStage.syncIndexes();
  });

  after(async () => {
    env.publicSiteKeys = originalKeys;
    env.publicAllowedOrigins = originalOrigins;
    await disconnectDB();
  });

  beforeEach(async () => {
    env.publicSiteKeys = [TEST_SITE_KEY_1, TEST_SITE_KEY_2];
    env.publicAllowedOrigins = ['https://starchainlabs.com', 'https://www.starchainlabs.com'];

    resetLoginRateLimiter();
    await resetPublicLeadRateLimiters();

    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
      Lead.deleteMany({}),
      LeadActivity.deleteMany({}),
      FollowUp.deleteMany({}),
    ]);

    await seedMasterData({ connect: false });
    await addPublicSources({ connect: false });
    defaultStage = await LeadStage.findOne({ isDefault: true });

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    adminUser = await User.create({
      name: 'Admin User',
      email: 'admin11@lms.test',
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    salesUser = await User.create({
      name: 'Sales User',
      email: 'sales11@lms.test',
      passwordHash,
      role: 'sales',
      isActive: true,
    });

    const aRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin11@lms.test', password: 'TestPass123!' });
    adminToken = aRes.body.data.token;
  });

  it('returns 503 when PUBLIC_SITE_KEYS is empty, and 401 on missing/invalid X-Site-Key', async () => {
    env.publicSiteKeys = [];
    const res503 = await request(app)
      .post('/api/public/leads')
      .send({ name: 'Test User', phone: '9876543210' });
    assert.equal(res503.status, 503);

    env.publicSiteKeys = [TEST_SITE_KEY_1];
    const resMissing = await request(app)
      .post('/api/public/leads')
      .send({ name: 'Test User', phone: '9876543210' });
    assert.equal(resMissing.status, 401);

    const resWrong = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', 'wrong_key_12345678901234567890123456')
      .send({ name: 'Test User', phone: '9876543210' });
    assert.equal(resWrong.status, 401);
  });

  it('enforces route-scoped CORS (allows configured origins & OPTIONS, blocks others, allows no-Origin server-to-server)', async () => {
    const preflightAllowed = await request(app)
      .options('/api/public/leads')
      .set('Origin', 'https://starchainlabs.com');
    assert.equal(preflightAllowed.status, 204);
    assert.equal(
      preflightAllowed.headers['access-control-allow-origin'],
      'https://starchainlabs.com'
    );

    const disallowed = await request(app)
      .post('/api/public/leads')
      .set('Origin', 'https://evil.example.com')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({ name: 'Blocked Origin', phone: '9876543210' });
    assert.equal(disallowed.status, 403);

    // Server-to-server without Origin header succeeds with rotated 2nd key
    const s2s = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_2)
      .send({ name: 'Server Lead', phone: '9876543210' });
    assert.equal(s2s.status, 200);
    assert.deepEqual(s2s.body, { success: true, message: 'Thank you', data: null });
  });

  it('creates public lead with notes composition, query-string stripping, and externalRef idempotency', async () => {
    const longMsg = 'A'.repeat(1100);
    const res = await request(app)
      .post('/api/public/leads')
      .set('Origin', 'https://www.starchainlabs.com')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Aarav Mehta',
        phone: '+91 98765-43210',
        email: 'AARAV@Example.com',
        company: 'Acme Corp',
        service: 'CRM Implementation',
        budget: '5L',
        message: longMsg.slice(0, 1000),
        landingPage: 'https://starchainlabs.com/pricing?utm_source=google&utm_medium=cpc&secret=xyz&gclid=G123',
        referrer: 'https://www.google.com/search?q=private+query&fbclid=FB1',
        utmSource: 'GOOGLE',
        utmMedium: 'CPC',
        gclid: 'G123',
        externalRef: 'wp-form-1001',
      });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { success: true, message: 'Thank you', data: null });

    const lead = await Lead.findOne({ phoneNormalized: '9876543210' }).populate('source').lean();
    assert.ok(lead);
    assert.equal(lead.createdVia, 'website_form');
    assert.equal(String(lead.stage), String(defaultStage._id));
    assert.equal(lead.assignedTo, null);
    assert.equal(lead.createdBy, null);
    assert.equal(lead.source.name, 'Google Ads');
    assert.equal(
      lead.landingPage,
      'https://starchainlabs.com/pricing?utm_source=google&utm_medium=cpc&gclid=G123'
    );
    assert.equal(lead.referrer, 'https://www.google.com/search?fbclid=FB1');
    assert.ok(lead.notes.startsWith('Service: CRM Implementation\nBudget: 5L\nCompany: Acme Corp\nMessage: '));
    assert.ok(lead.notes.length <= 1000);

    // Duplicate externalRef -> no new lead or activity
    const retryRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Different Name',
        phone: '9999988888',
        externalRef: 'wp-form-1001',
      });
    assert.equal(retryRes.status, 200);
    assert.equal(await Lead.countDocuments({}), 1);
    assert.equal(await LeadActivity.countDocuments({}), 1);
  });

  it('handles honeypot hp_token, unknown keys 400, phone validation 400, and 10kb body limit', async () => {
    const hpRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Bot Lead',
        phone: '9876543210',
        hp_token: 'spam-filled',
      });
    assert.equal(hpRes.status, 200);
    assert.equal(await Lead.countDocuments({}), 0);

    const unknownRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Bad Payload',
        phone: '9876543210',
        stage: defaultStage._id.toString(),
      });
    assert.equal(unknownRes.status, 400);

    const badPhoneRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Short Phone',
        phone: '12345',
      });
    assert.equal(badPhoneRes.status, 400);

    const bigBodyRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Big Body',
        phone: '9876543210',
        extraPad: 'x'.repeat(12000),
      });
    assert.equal(bigBodyRes.status, 413);
  });

  it('maps sources with current > lastTouch > firstTouch, hostname matching, and fallback chain', async () => {
    const cases = [
      {
        phone: '9100000001',
        payload: { utmSource: 'facebook', utmMedium: 'paid' },
        expected: 'Facebook Ads',
      },
      {
        phone: '9100000002',
        payload: { utmSource: 'IndiaMART' },
        expected: 'IndiaMART',
      },
      {
        phone: '9100000003',
        payload: { utmSource: 'WhatsApp' },
        expected: 'WhatsApp',
      },
      {
        phone: '9100000004',
        payload: { referrer: 'https://www.google.co.in/search?q=crm' },
        expected: 'Organic Search',
      },
      {
        phone: '9100000005',
        // Hostname spoofing via query string must NOT match google
        payload: { referrer: 'https://evil.example.com/?next=google.com' },
        expected: 'Direct',
      },
      {
        phone: '9100000006',
        payload: {
          lastTouch: { referrer: 'https://l.instagram.com/link' },
          firstTouch: { utm_source: 'indiamart' },
        },
        expected: 'Social Media',
      },
      {
        phone: '9100000007',
        payload: {
          firstTouch: { gclid: 'G-FIRST' },
        },
        expected: 'Google Ads',
      },
    ];

    for (const c of cases) {
      const res = await request(app)
        .post('/api/public/leads')
        .set('X-Site-Key', TEST_SITE_KEY_1)
        .send({ name: `Lead ${c.phone}`, phone: c.phone, ...c.payload });
      assert.equal(res.status, 200);
      const doc = await Lead.findOne({ phoneNormalized: c.phone }).populate('source').lean();
      assert.equal(doc.source.name, c.expected, `Failed source mapping for ${c.phone}`);
    }

    // Fallback when Direct is deactivated -> Website
    await LeadSource.updateOne({ name: 'Direct' }, { $set: { isActive: false } });
    const fbRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({ name: 'Fallback Lead', phone: '9100000008' });
    assert.equal(fbRes.status, 200);
    const fbDoc = await Lead.findOne({ phoneNormalized: '9100000008' }).populate('source').lean();
    assert.equal(fbDoc.source.name, 'Website');

    // addPublicSources is idempotent
    const addAgain = await addPublicSources({ connect: false });
    assert.deepEqual(addAgain.added, []);
  });

  it('logs lead_resubmitted on duplicate phone/email without leaking existing lead data', async () => {
    await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Original Person',
        phone: '9876543210',
        email: 'person@example.com',
      });

    // Different phone format
    const dupPhoneRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Someone Else',
        phone: '+91-9876543210',
        utmSource: 'whatsapp',
      });
    assert.equal(dupPhoneRes.status, 200);
    assert.deepEqual(dupPhoneRes.body, { success: true, message: 'Thank you', data: null });

    // Matching email with different phone
    const dupEmailRes = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({
        name: 'Another Phone',
        phone: '9123456789',
        email: 'PERSON@example.com',
      });
    assert.equal(dupEmailRes.status, 200);
    assert.deepEqual(dupEmailRes.body, { success: true, message: 'Thank you', data: null });

    assert.equal(await Lead.countDocuments({}), 1);
    const resubActs = await LeadActivity.find({ type: 'lead_resubmitted' }).lean();
    assert.equal(resubActs.length, 2);
    assert.equal(resubActs[0].actor, null);
    assert.equal(resubActs[0].meta.phone, undefined);
    assert.equal(resubActs[0].meta.email, undefined);
  });

  it('allows 40 valid server-to-server requests from same IP without 429, and rate-limits invalid keys', async () => {
    for (let i = 0; i < 40; i += 1) {
      const res = await request(app)
        .post('/api/public/leads')
        .set('X-Site-Key', TEST_SITE_KEY_1)
        .send({ name: `Batch ${i}`, phone: `98111${String(i).padStart(5, '0')}` });
      assert.equal(res.status, 200);
    }

    // 20 invalid key attempts allowed -> 21st gets 429
    for (let i = 0; i < 20; i += 1) {
      const bad = await request(app)
        .post('/api/public/leads')
        .set('X-Site-Key', 'invalid_key_1234567890123456789012345')
        .send({ name: 'Bad', phone: '9876543210' });
      assert.equal(bad.status, 401);
    }
    const limitedBad = await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', 'invalid_key_1234567890123456789012345')
      .send({ name: 'Bad', phone: '9876543210' });
    assert.equal(limitedBad.status, 429);
  });

  it('works cleanly with createdBy: null across list, detail, timeline, board, export, assign, bulk-assign, notes, delete, and backfillTimeline', async () => {
    await request(app)
      .post('/api/public/leads')
      .set('X-Site-Key', TEST_SITE_KEY_1)
      .send({ name: 'Public Null Creator', phone: '9822200001' });

    const lead = await Lead.findOne({ phoneNormalized: '9822200001' }).lean();
    const leadId = String(lead._id);

    const [listRes, detailRes, timelineRes, boardRes, exportRes, noteRes, assignRes] =
      await Promise.all([
        request(app).get('/api/leads').set('Authorization', `Bearer ${adminToken}`),
        request(app).get(`/api/leads/${leadId}`).set('Authorization', `Bearer ${adminToken}`),
        request(app).get(`/api/leads/${leadId}/timeline`).set('Authorization', `Bearer ${adminToken}`),
        request(app).get('/api/leads/board').set('Authorization', `Bearer ${adminToken}`),
        request(app).get('/api/leads/export').set('Authorization', `Bearer ${adminToken}`),
        request(app)
          .post(`/api/leads/${leadId}/notes`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ text: 'Follow up note' }),
        request(app)
          .patch(`/api/leads/${leadId}/assign`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ assignedTo: String(salesUser._id) }),
      ]);

    assert.equal(listRes.status, 200);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.lead.createdBy, null);
    assert.equal(timelineRes.status, 200);
    assert.equal(boardRes.status, 200);
    assert.equal(exportRes.status, 200);
    assert.equal(noteRes.status, 201);
    assert.equal(assignRes.status, 200);

    const bulkRes = await request(app)
      .post('/api/leads/bulk-assign')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadIds: [leadId], assignedTo: null });
    assert.equal(bulkRes.status, 200);

    // backfillTimeline on a null-createdBy lead without activity must not crash
    await LeadActivity.deleteMany({ lead: lead._id, type: 'lead_created' });
    const bf = await backfillTimeline({ connect: false });
    assert.equal(bf.insertedCount, 1);

    const delRes = await request(app)
      .delete(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delRes.status, 200);
  });
});
