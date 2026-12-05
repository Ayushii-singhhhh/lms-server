const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcrypt');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_for_module2_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const env = require('../config/env');
const { connectDB, disconnectDB } = require('../db/connection');
const User = require('../models/User');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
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

describe('Module 2: Lead Sources & Lead Stages', () => {
  let adminToken;
  let managerToken;
  let salesToken;

  before(async () => {
    await connectDB(env.mongodbTestUri);
    await Promise.all([LeadSource.syncIndexes(), LeadStage.syncIndexes()]);
  });

  after(async () => {
    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
    ]);
    await disconnectDB();
  });

  beforeEach(async () => {
    await resetLoginRateLimiter();
    await Promise.all([
      User.deleteMany({}),
      LeadSource.deleteMany({}),
      LeadStage.deleteMany({}),
    ]);

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    await User.insertMany([
      { name: 'Admin', email: 'admin2@test.local', passwordHash, role: 'admin', isActive: true },
      { name: 'Manager', email: 'manager2@test.local', passwordHash, role: 'manager', isActive: true },
      { name: 'Sales', email: 'sales2@test.local', passwordHash, role: 'sales', isActive: true },
    ]);

    const [aRes, mRes, sRes] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'admin2@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'manager2@test.local', password: 'TestPass123!' }),
      request(app).post('/api/auth/login').send({ email: 'sales2@test.local', password: 'TestPass123!' }),
    ]);

    adminToken = aRes.body.data.token;
    managerToken = mRes.body.data.token;
    salesToken = sRes.body.data.token;
  });

  it('seeds default sources and stages only when collections are empty, with 1 default stage', async () => {
    const first = await seedMasterData({ connect: false });
    assert.equal(first.seededSources, true);
    assert.equal(first.seededStages, true);

    const sources = await LeadSource.find({});
    const stages = await LeadStage.find({});
    assert.equal(sources.length, 9);
    assert.equal(stages.length, 7);

    const defaultStages = stages.filter((s) => s.isDefault);
    assert.equal(defaultStages.length, 1);
    assert.equal(defaultStages[0].name, 'New');
    assert.equal(defaultStages[0].type, 'open');

    // Re-running seed skips non-empty collections
    const second = await seedMasterData({ connect: false });
    assert.equal(second.seededSources, false);
    assert.equal(second.seededStages, false);
    assert.equal(await LeadSource.countDocuments(), 9);
    assert.equal(await LeadStage.countDocuments(), 7);
  });

  it('allows all roles to GET lists and ?isActive=true, but restricts writes to admin only', async () => {
    await seedMasterData({ connect: false });

    for (const token of [adminToken, managerToken, salesToken]) {
      const srcRes = await request(app)
        .get('/api/lead-sources')
        .set('Authorization', `Bearer ${token}`);
      assert.equal(srcRes.status, 200);
      assert.equal(srcRes.body.data.sources.length, 9);

      const stgRes = await request(app)
        .get('/api/lead-stages')
        .set('Authorization', `Bearer ${token}`);
      assert.equal(stgRes.status, 200);
      assert.equal(stgRes.body.data.stages.length, 7);
    }

    for (const token of [managerToken, salesToken]) {
      const createSrc = await request(app)
        .post('/api/lead-sources')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'LinkedIn' });
      assert.equal(createSrc.status, 403);

      const createStg = await request(app)
        .post('/api/lead-stages')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Follow Up' });
      assert.equal(createStg.status, 403);
    }
  });

  it('handles source CRUD, auto sortOrder (max+1), case-insensitive 409, invalid ID 400, and ?isActive=true', async () => {
    await seedMasterData({ connect: false });

    // Create without sortOrder -> max (8) + 1 = 9
    const createRes = await request(app)
      .post('/api/lead-sources')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'LinkedIn Ads' });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.data.source.sortOrder, 9);
    const createdId = createRes.body.data.source.id;

    // Case-insensitive duplicate -> 409
    const dupRes = await request(app)
      .post('/api/lead-sources')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'website' });
    assert.equal(dupRes.status, 409);

    // Invalid ObjectId -> 400
    const badIdRes = await request(app)
      .put('/api/lead-sources/bad-id')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Updated' });
    assert.equal(badIdRes.status, 400);

    // NoSQL injection -> 400
    const injRes = await request(app)
      .post('/api/lead-sources')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: { $ne: '' } });
    assert.equal(injRes.status, 400);

    // Update name
    const updateRes = await request(app)
      .put(`/api/lead-sources/${createdId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'LinkedIn' });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.data.source.name, 'LinkedIn');

    // Deactivate
    const deactRes = await request(app)
      .patch(`/api/lead-sources/${createdId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(deactRes.status, 200);
    assert.equal(deactRes.body.data.source.isActive, false);

    // ?isActive=true excludes deactivated source
    const activeOnly = await request(app)
      .get('/api/lead-sources?isActive=true')
      .set('Authorization', `Bearer ${salesToken}`);
    assert.equal(activeOnly.status, 200);
    assert.equal(activeOnly.body.data.sources.length, 9);
  });

  it('enforces default stage rules, switches default safely, and blocks last active won/lost deactivation or type change', async () => {
    await seedMasterData({ connect: false });

    const listRes = await request(app)
      .get('/api/lead-stages')
      .set('Authorization', `Bearer ${adminToken}`);
    const stages = listRes.body.data.stages;
    const newStage = stages.find((s) => s.name === 'New');
    const contactedStage = stages.find((s) => s.name === 'Contacted');
    const wonStage = stages.find((s) => s.name === 'Won');
    const lostStage = stages.find((s) => s.name === 'Lost');

    // Default stage cannot be deactivated
    const deactDefault = await request(app)
      .patch(`/api/lead-stages/${newStage.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(deactDefault.status, 400);

    // Default stage cannot become won or lost
    const changeDefaultType = await request(app)
      .put(`/api/lead-stages/${newStage.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ type: 'won' });
    assert.equal(changeDefaultType.status, 400);

    // Last active won/lost cannot be deactivated or have type changed
    const deactWon = await request(app)
      .patch(`/api/lead-stages/${wonStage.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(deactWon.status, 400);

    const changeLostType = await request(app)
      .put(`/api/lead-stages/${lostStage.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ type: 'open' });
    assert.equal(changeLostType.status, 400);

    // Create a second active won stage -> now first won stage CAN be deactivated
    const won2Res = await request(app)
      .post('/api/lead-stages')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Closed Won VIP', type: 'won', color: '#059669' });
    assert.equal(won2Res.status, 201);
    assert.equal(won2Res.body.data.stage.sortOrder, 7);

    const deactFirstWon = await request(app)
      .patch(`/api/lead-stages/${wonStage.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(deactFirstWon.status, 200);

    // Switch default via PUT to Contacted (old default unset first -> no partial unique index error)
    const switchDefaultPut = await request(app)
      .put(`/api/lead-stages/${contactedStage.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isDefault: true });
    assert.equal(switchDefaultPut.status, 200);
    assert.equal(switchDefaultPut.body.data.stage.isDefault, true);

    // Create new stage with isDefault: true (old default unset first)
    const createDefault = await request(app)
      .post('/api/lead-stages')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Inbox', type: 'open', isDefault: true });
    assert.equal(createDefault.status, 201);
    assert.equal(createDefault.body.data.stage.isDefault, true);

    const allDefaults = await LeadStage.find({ isDefault: true });
    assert.equal(allDefaults.length, 1);
    assert.equal(allDefaults[0].name, 'Inbox');
  });

  it('requires all stages (including inactive) in PATCH /api/lead-stages/reorder and rejects partial lists', async () => {
    await seedMasterData({ connect: false });

    // Add a second won stage and deactivate one open stage
    const extraRes = await request(app)
      .post('/api/lead-stages')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Follow Up', type: 'open' });
    const extraId = extraRes.body.data.stage.id;

    await request(app)
      .patch(`/api/lead-stages/${extraId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });

    const listRes = await request(app)
      .get('/api/lead-stages')
      .set('Authorization', `Bearer ${adminToken}`);
    const allIds = listRes.body.data.stages.map((s) => s.id);
    assert.equal(allIds.length, 8);

    // Partial list (missing inactive stage) -> 400
    const partialRes = await request(app)
      .patch('/api/lead-stages/reorder')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ orderedIds: allIds.slice(0, 7) });
    assert.equal(partialRes.status, 400);

    // Duplicate ID -> 400
    const dupOrderRes = await request(app)
      .patch('/api/lead-stages/reorder')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ orderedIds: [allIds[0], allIds[0], ...allIds.slice(2)] });
    assert.equal(dupOrderRes.status, 400);

    // Valid full reversed list -> 200
    const reversed = [...allIds].reverse();
    const reorderRes = await request(app)
      .patch('/api/lead-stages/reorder')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ orderedIds: reversed });
    assert.equal(reorderRes.status, 200);
    assert.deepEqual(
      reorderRes.body.data.stages.map((s) => s.id),
      reversed
    );
    assert.equal(reorderRes.body.data.stages[0].sortOrder, 0);
    assert.equal(reorderRes.body.data.stages[7].sortOrder, 7);
  });
});
