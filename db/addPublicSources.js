const env = require('../config/env');
const { connectDB, disconnectDB } = require('./connection');
const LeadSource = require('../models/LeadSource');

const PUBLIC_SOURCE_NAMES = ['Organic Search', 'Social Media', 'Direct'];

/**
 * Idempotently insert missing public lead sources without requiring an empty collection.
 * @param {{ connect?: boolean }} [options]
 */
async function addPublicSources({ connect = true } = {}) {
  if (connect) {
    await connectDB(env.mongodbUri);
  }

  try {
    await LeadSource.syncIndexes();
    const existing = await LeadSource.find({}, 'name sortOrder').lean();
    const existingLower = new Set(existing.map((s) => s.name.trim().toLowerCase()));
    let nextSortOrder =
      existing.reduce((max, s) => Math.max(max, Number(s.sortOrder) || 0), -1) + 1;

    const toInsert = [];
    for (const name of PUBLIC_SOURCE_NAMES) {
      if (!existingLower.has(name.toLowerCase())) {
        toInsert.push({
          name,
          sortOrder: nextSortOrder,
          isActive: true,
        });
        nextSortOrder += 1;
      }
    }

    if (toInsert.length === 0) {
      console.log('All public lead sources already exist. Skipping.');
      return { added: [] };
    }

    await LeadSource.insertMany(toInsert);
    console.log(`Added public lead sources: ${toInsert.map((s) => s.name).join(', ')}`);
    return { added: toInsert.map((s) => s.name) };
  } finally {
    if (connect) {
      await disconnectDB();
    }
  }
}

if (require.main === module) {
  addPublicSources({ connect: true }).catch((error) => {
    console.error('Add public sources failed:', error.message);
    process.exit(1);
  });
}

module.exports = { addPublicSources, PUBLIC_SOURCE_NAMES };
