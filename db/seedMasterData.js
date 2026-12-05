const env = require('../config/env');
const { STAGE_TYPES } = require('../config/constants');
const { connectDB, disconnectDB } = require('./connection');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');

const DEFAULT_SOURCES = [
  { name: 'Website', sortOrder: 0, isActive: true },
  { name: 'Facebook Ads', sortOrder: 1, isActive: true },
  { name: 'Google Ads', sortOrder: 2, isActive: true },
  { name: 'IndiaMART', sortOrder: 3, isActive: true },
  { name: 'Referral', sortOrder: 4, isActive: true },
  { name: 'Walk-in', sortOrder: 5, isActive: true },
  { name: 'Phone Call', sortOrder: 6, isActive: true },
  { name: 'WhatsApp', sortOrder: 7, isActive: true },
  { name: 'Other', sortOrder: 8, isActive: true },
];

const DEFAULT_STAGES = [
  { name: 'New', sortOrder: 0, color: '#3B82F6', type: STAGE_TYPES.OPEN, isActive: true, isDefault: true },
  { name: 'Contacted', sortOrder: 1, color: '#8B5CF6', type: STAGE_TYPES.OPEN, isActive: true, isDefault: false },
  { name: 'Qualified', sortOrder: 2, color: '#06B6D4', type: STAGE_TYPES.OPEN, isActive: true, isDefault: false },
  { name: 'Proposal Sent', sortOrder: 3, color: '#F59E0B', type: STAGE_TYPES.OPEN, isActive: true, isDefault: false },
  { name: 'Negotiation', sortOrder: 4, color: '#EC4899', type: STAGE_TYPES.OPEN, isActive: true, isDefault: false },
  { name: 'Won', sortOrder: 5, color: '#10B981', type: STAGE_TYPES.WON, isActive: true, isDefault: false },
  { name: 'Lost', sortOrder: 6, color: '#EF4444', type: STAGE_TYPES.LOST, isActive: true, isDefault: false },
];

/**
 * Seed default Lead Sources and Lead Stages only when each collection is empty.
 * @param {{ connect?: boolean }} [options]
 */
async function seedMasterData({ connect = true } = {}) {
  if (connect) {
    await connectDB(env.mongodbUri);
  }

  try {
    await Promise.all([LeadSource.syncIndexes(), LeadStage.syncIndexes()]);

    const sourceCount = await LeadSource.countDocuments();
    let seededSources = false;
    if (sourceCount === 0) {
      await LeadSource.insertMany(DEFAULT_SOURCES);
      seededSources = true;
      console.log(`Seeded ${DEFAULT_SOURCES.length} default lead sources.`);
    } else {
      console.log(`Lead sources collection already has ${sourceCount} document(s). Skipping.`);
    }

    const stageCount = await LeadStage.countDocuments();
    let seededStages = false;
    if (stageCount === 0) {
      await LeadStage.insertMany(DEFAULT_STAGES);
      seededStages = true;
      console.log(`Seeded ${DEFAULT_STAGES.length} default lead stages.`);
    } else {
      console.log(`Lead stages collection already has ${stageCount} document(s). Skipping.`);
    }

    return { seededSources, seededStages };
  } finally {
    if (connect) {
      await disconnectDB();
    }
  }
}

if (require.main === module) {
  seedMasterData({ connect: true }).catch((error) => {
    console.error('Master data seed failed:', error.message);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_SOURCES,
  DEFAULT_STAGES,
  seedMasterData,
};
