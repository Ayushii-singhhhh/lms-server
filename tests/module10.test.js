const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module10_suite';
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
const ImportBatch = require('../models/ImportBatch');
const { seedMasterData } = require('../db/seedMasterData');
const {
  resetLoginRateLimiter,
  resetImportRateLimiter,
  resetExportRateLimiter,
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

describe('Module 10: Leads CSV Import & Export', () => {
  let adminUser;
  let managerUser;
  let salesUser;
  let adminToken;
  let managerToken;
  let salesToken;
  let websiteSource;
  let referralSource;
  let defaultStage;
  let contactedStage;

  before(async () => {
    assertIsolatedTestDatabase();
    await connectDB(env.mongodbTestUri);
    await Lead.syncIndexes();
    await LeadActivity.syncIndexes();
    await FollowUp.syncIndexes();
    await ImportBatch.syncIndexes();
  });

  after(async () => {
    delete process.env.EXPORT_MAX_ROWS;
    await disconnectDB();
  });

  beforeEach(async () => {
    delete process.env.EXPORT_MAX_ROWS;
    resetLoginRateLimiter();
    resetImportRateLimiter();
    resetExportRateLimiter();

    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
      Lead.deleteMany({}),
      LeadActivity.deleteMany({}),
      FollowUp.deleteMany({}),
      ImportBatch.deleteMany({}),
    ]);

    await seedMasterData({ connect: false });
    websiteSource = await LeadSource.findOne({ name: 'Website' });
    referralSource = await LeadSource.findOne({ name: 'Referral' });
    defaultStage = await LeadStage.findOne({ isDefault: true });
    contactedStage = await LeadStage.findOne({ name: 'Contacted' });

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    adminUser = await User.create({
      name: 'Admin User',
      email: 'admin10@lms.test',
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    managerUser = await User.create({
      name: 'Manager User',
      email: 'manager10@lms.test',
      passwordHash,
      role: 'manager',
      isActive: true,
    });
    salesUser = await User.create({
      name: 'Sales User',
      email: 'sales10@lms.test',
      passwordHash,
      role: 'sales',
      isActive: true,
    });

    const [aRes, mRes, sRes] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin10@lms.test', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'manager10@lms.test', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales10@lms.test', password: 'TestPass123!' }),
    ]);

    adminToken = aRes.body.data.token;
    managerToken = mRes.body.data.token;
    salesToken = sRes.body.data.token;
  });

  it('enforces RBAC: sales gets 403 on all import/export routes; manager cannot undo', async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();
    const salesResponses = await Promise.all([
      request(app).get('/api/leads/import/template').set('Authorization', `Bearer ${salesToken}`),
      request(app)
        .post('/api/leads/import')
        .set('Authorization', `Bearer ${salesToken}`)
        .send({ rows: [{ name: 'Test', phone: '9876543210', source: 'Website' }], dryRun: true }),
      request(app).get('/api/leads/imports').set('Authorization', `Bearer ${salesToken}`),
      request(app).post(`/api/leads/imports/${fakeId}/undo`).set('Authorization', `Bearer ${salesToken}`),
      request(app).get('/api/leads/export').set('Authorization', `Bearer ${salesToken}`),
    ]);

    for (const res of salesResponses) {
      assert.equal(res.status, 403);
    }

    const mgrUndoRes = await request(app)
      .post(`/api/leads/imports/${fakeId}/undo`)
      .set('Authorization', `Bearer ${managerToken}`);
    assert.equal(mgrUndoRes.status, 403);
  });

  it('serves CSV import template with UTF-8 BOM and Excel Text format tip', async () => {
    const res = await request(app)
      .get('/api/leads/import/template')
      .set('Authorization', `Bearer ${managerToken}`);

    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/csv/i);
    assert.match(res.headers['content-disposition'], /leads-import-template\.csv/);
    assert.ok(res.text.startsWith('\uFEFFname,phone,email,company,city,notes,source,stage,assignedToEmail,referredBy'));
    assert.match(res.text, /Text format/);
  });

  it('dryRun validates scientific phone, apostrophe unescape, and duplicates without writing to DB', async () => {
    await Lead.create({
      name: 'Secret Existing Lead',
      phone: '9999988888',
      phoneNormalized: '9999988888',
      email: 'existing@lms.test',
      source: websiteSource._id,
      stage: defaultStage._id,
      createdBy: adminUser._id,
    });

    const res = await request(app)
      .post('/api/leads/import')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        dryRun: true,
        defaultSourceId: websiteSource._id.toString(),
        rows: [
          {
            name: "'Valid Imported",
            phone: "'+919111122222",
            email: 'valid@example.com',
            company: "'Acme",
            assignedToEmail: 'sales10@lms.test',
          },
          {
            name: 'Sci Phone Lead',
            phone: '9.87654E+09',
          },
          {
            name: 'DB Dup Phone',
            phone: '9999988888',
          },
          {
            name: 'File Dup Phone',
            phone: '9111122222',
          },
        ],
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.dryRun, true);
    assert.deepEqual(res.body.data.counts, {
      total: 4,
      imported: 1,
      duplicate: 2,
      invalid: 1,
    });
    assert.equal(
      res.body.data.errors[0].errors[0],
      'Phone Excel ne scientific format mein badal diya, column ko Text format mein rakho'
    );
    // Ensure no existing lead name/id leaked in duplicates
    const dupJson = JSON.stringify(res.body.data.duplicates);
    assert.ok(!dupJson.includes('Secret Existing Lead'));

    // Ensure nothing was persisted
    assert.equal(await Lead.countDocuments({}), 1);
    assert.equal(await ImportBatch.countDocuments({}), 0);
  });

  it('imports leads, strips leading apostrophe, records activities, and accepts 500KB payload', async () => {
    const padding = 'x'.repeat(950);
    const bigRows = Array.from({ length: 550 }, (_, idx) => ({
      name: `'Bulk Lead ${idx}`,
      phone: `'98000${String(idx).padStart(5, '0')}`,
      notes: padding,
      source: idx % 2 === 0 ? 'Website' : 'Referral',
      assignedToEmail: idx === 0 ? 'sales10@lms.test' : '',
    }));

    const payloadBytes = Buffer.byteLength(JSON.stringify({ rows: bigRows, dryRun: false }), 'utf8');
    assert.ok(payloadBytes > 500 * 1024, `Expected >500KB payload, got ${payloadBytes}`);

    const res = await request(app)
      .post('/api/leads/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rows: bigRows, dryRun: false });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.counts.imported, 550);
    assert.equal(res.body.data.batch.status, 'completed');

    const firstLead = await Lead.findOne({ phoneNormalized: '9800000000' }).lean();
    assert.equal(firstLead.name, 'Bulk Lead 0');
    assert.equal(firstLead.phone, '9800000000');
    assert.equal(firstLead.createdVia, 'import');
    assert.equal(String(firstLead.assignedTo), String(salesUser._id));
    assert.equal(String(firstLead.importedInitialStage), String(defaultStage._id));

    const acts = await LeadActivity.find({ lead: firstLead._id }).lean();
    assert.equal(acts.length, 2);

    const listRes = await request(app)
      .get('/api/leads/imports')
      .set('Authorization', `Bearer ${managerToken}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.batches.length, 1);
    assert.equal(listRes.body.data.batches[0].counts.imported, 550);
  });

  it('undoes only untouched leads (activity-verified) even if default stage changed, and blocks repeat/expired undo', async () => {
    const importRes = await request(app)
      .post('/api/leads/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        dryRun: false,
        defaultSourceId: websiteSource._id.toString(),
        rows: [
          { name: 'Untouched Lead', phone: '9111100001' },
          { name: 'Note Touched Lead', phone: '9111100002' },
          { name: 'Stage Touched Lead', phone: '9111100003' },
          { name: 'FollowUp Touched Lead', phone: '9111100004' },
        ],
      });

    assert.equal(importRes.status, 201);
    const batchId = importRes.body.data.batch.id;

    // Change system default stage AFTER import: Untouched Lead must still be undone!
    await LeadStage.updateMany({}, { $set: { isDefault: false } });
    await LeadStage.updateOne({ _id: contactedStage._id }, { $set: { isDefault: true } });

    const noteLead = await Lead.findOne({ phoneNormalized: '9111100002' });
    const stageLead = await Lead.findOne({ phoneNormalized: '9111100003' });
    const fuLead = await Lead.findOne({ phoneNormalized: '9111100004' });

    await request(app)
      .post(`/api/leads/${noteLead._id}/notes`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ text: 'Called once' });

    await request(app)
      .patch(`/api/leads/${stageLead._id}/stage`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stage: contactedStage._id.toString() });

    await FollowUp.create({
      lead: fuLead._id,
      assignedTo: adminUser._id,
      createdBy: adminUser._id,
      dueAt: new Date(Date.now() + 3600 * 1000),
      type: 'call',
      status: 'cancelled',
    });

    const undoRes = await request(app)
      .post(`/api/leads/imports/${batchId}/undo`)
      .set('Authorization', `Bearer ${adminToken}`);

    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.body.data.deletedCount, 1);
    assert.equal(undoRes.body.data.skippedTouchedCount, 3);
    assert.equal(undoRes.body.data.batch.status, 'undone');

    const untouchedAfter = await Lead.findOne({ phoneNormalized: '9111100001' });
    assert.equal(untouchedAfter.isDeleted, true);

    const repeatRes = await request(app)
      .post(`/api/leads/imports/${batchId}/undo`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(repeatRes.status, 409);

    // Expired batch (> 7 days)
    const oldBatch = await ImportBatch.create({
      uploadedBy: adminUser._id,
      counts: { total: 1, imported: 1, duplicate: 0, invalid: 0 },
      status: 'completed',
    });
    await ImportBatch.collection.updateOne(
      { _id: oldBatch._id },
      { $set: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) } }
    );
    const expiredRes = await request(app)
      .post(`/api/leads/imports/${oldBatch._id}/undo`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(expiredRes.status, 400);
  });

  it('exports CSV with BOM, formula escaping, RFC 4180 quoting, filters, and max-row limit', async () => {
    await Lead.create([
      {
        name: '=HYPERLINK("http://evil")',
        phone: '+919876500001',
        phoneNormalized: '9876500001',
        company: 'Acme, "Global" Inc',
        notes: 'Line1\nLine2',
        source: websiteSource._id,
        stage: defaultStage._id,
        createdBy: adminUser._id,
      },
      {
        name: 'Referral Lead',
        phone: '9876500002',
        phoneNormalized: '9876500002',
        source: referralSource._id,
        stage: defaultStage._id,
        createdBy: adminUser._id,
      },
      {
        name: 'Deleted Lead',
        phone: '9876500003',
        phoneNormalized: '9876500003',
        source: websiteSource._id,
        stage: defaultStage._id,
        createdBy: adminUser._id,
        isDeleted: true,
      },
    ]);

    const exportRes = await request(app)
      .get(`/api/leads/export?source=${websiteSource._id.toString()}`)
      .set('Authorization', `Bearer ${managerToken}`);

    assert.equal(exportRes.status, 200);
    assert.match(exportRes.headers['content-type'], /text\/csv/i);
    assert.ok(exportRes.text.startsWith('\uFEFFName,Phone,Email,Company,City,Source,Stage,Stage Type,Assigned To,Created At,Stage Changed At,Next Follow-Up At,Notes,Referred By'));
    assert.ok(exportRes.text.includes('"\'=HYPERLINK(""http://evil"")"'));
    assert.ok(exportRes.text.includes("'+919876500001"));
    assert.ok(exportRes.text.includes('"Acme, ""Global"" Inc"'));
    assert.ok(exportRes.text.includes('"Line1\nLine2"'));
    assert.ok(!exportRes.text.includes('Referral Lead'));
    assert.ok(!exportRes.text.includes('Deleted Lead'));

    // Export max row limit check
    process.env.EXPORT_MAX_ROWS = '1';
    const limitRes = await request(app)
      .get('/api/leads/export')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(limitRes.status, 400);
    assert.match(limitRes.body.message, /Export limit exceeded/i);
  });
});
