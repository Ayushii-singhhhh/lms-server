const mongoose = require('mongoose');
const env = require('../config/env');
const { ACTIVITY_TYPES } = require('../config/constants');
const { connectDB, disconnectDB } = require('./connection');
const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');

async function backfillTimeline({ connect = true } = {}) {
  if (connect) {
    await connectDB(env.mongodbUri);
  }

  try {
    await LeadActivity.syncIndexes();

    const existingLeadIds = await LeadActivity.distinct('lead', {
      type: ACTIVITY_TYPES.LEAD_CREATED,
    });

    const query =
      existingLeadIds.length > 0
        ? { _id: mongoose.trusted({ $nin: existingLeadIds }) }
        : {};

    const leadsWithoutCreation = await Lead.find(
      query,
      '_id createdAt createdBy createdVia'
    );

    if (leadsWithoutCreation.length === 0) {
      console.log('No leads require timeline backfill. Skipping.');
      return { insertedCount: 0 };
    }

    const docs = leadsWithoutCreation.map((lead) => ({
      lead: lead._id,
      actor: lead.createdBy,
      type: ACTIVITY_TYPES.LEAD_CREATED,
      text: null,
      meta: { createdVia: lead.createdVia || 'manual' },
      createdAt: lead.createdAt,
      updatedAt: lead.createdAt,
    }));

    const inserted = await LeadActivity.insertMany(docs);
    console.log(`Backfilled lead_created timeline events for ${inserted.length} lead(s).`);
    return { insertedCount: inserted.length };
  } finally {
    if (connect) {
      await disconnectDB();
    }
  }
}

if (require.main === module) {
  backfillTimeline({ connect: true }).catch((error) => {
    console.error('Backfill timeline failed:', error.message);
    process.exit(1);
  });
}

module.exports = {
  backfillTimeline,
};
