const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDB, disconnectDB } = require('./connection');
const Lead = require('../models/Lead');

async function backfillAssignment({ connect = true } = {}) {
  if (connect) {
    await connectDB(env.mongodbUri);
  }

  try {
    const leadsToBackfill = await Lead.find(
      {
        assignedTo: mongoose.trusted({ $ne: null }),
        assignedAt: null,
      },
      '_id createdAt createdBy'
    );

    if (leadsToBackfill.length === 0) {
      console.log('No leads require assignment backfill. Skipping.');
      return { updatedCount: 0 };
    }

    const bulkOps = leadsToBackfill.map((lead) => ({
      updateOne: {
        filter: { _id: lead._id, assignedAt: null },
        update: {
          $set: {
            assignedAt: lead.createdAt,
            assignedBy: lead.createdBy,
          },
        },
      },
    }));

    const result = await Lead.bulkWrite(bulkOps);
    console.log(`Backfilled assignment fields for ${result.modifiedCount} lead(s).`);
    return { updatedCount: result.modifiedCount };
  } finally {
    if (connect) {
      await disconnectDB();
    }
  }
}

if (require.main === module) {
  backfillAssignment({ connect: true }).catch((error) => {
    console.error('Backfill assignment failed:', error.message);
    process.exit(1);
  });
}

module.exports = {
  backfillAssignment,
};
