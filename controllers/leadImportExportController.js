const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const LeadActivity = require('../models/LeadActivity');
const FollowUp = require('../models/FollowUp');
const ImportBatch = require('../models/ImportBatch');
const User = require('../models/User');
const {
  ROLES,
  CREATED_VIA,
  ACTIVITY_TYPES,
  FOLLOW_UP_STATUSES,
} = require('../config/constants');
const { buildLeadFilterConditions } = require('./leadController');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeImportBatch } = require('../utils/response');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SCIENTIFIC_PHONE_REGEX = /[eE][+-]?\d+/;
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;
const UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DB_DUP_CHUNK_SIZE = 500;

function stripLeadingApostrophe(value) {
  if (value === null || value === undefined) return '';
  const trimmed = String(value).trim();
  return trimmed.startsWith("'") ? trimmed.slice(1).trim() : trimmed;
}

function getTodayISTDateString() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatISTDateTime(dateValue) {
  if (!dateValue) return '';
  const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.day}-${map.month}-${map.year} ${hour}:${map.minute}`;
}

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (FORMULA_PREFIX_REGEX.test(str)) {
    str = `'${str}`;
  }
  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsvRow(cells) {
  return `${cells.map(csvEscape).join(',')}\r\n`;
}

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

async function getImportTemplate(_req, res) {
  const headers = [
    'name',
    'phone',
    'email',
    'company',
    'city',
    'notes',
    'source',
    'stage',
    'assignedToEmail',
    'referredBy',
  ];
  const sampleRow = [
    'Aarav Sharma',
    '9876543210',
    'aarav@example.com',
    'Acme Pvt Ltd',
    'Mumbai',
    'Tip: Excel mein phone column ko Text format mein rakho taaki scientific notation na bane',
    'Website',
    'New',
    'sales@company.com',
    'Rahul Verma',
  ];

  const csv = `\uFEFF${toCsvRow(headers)}${toCsvRow(sampleRow)}`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="leads-import-template.csv"');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(csv);
}

async function importLeads(req, res, next) {
  try {
    const { rows, defaultSourceId, dryRun } = req.body;

    const [activeSources, activeStages, activeAssignees] = await Promise.all([
      LeadSource.find({ isActive: true }, '_id name').lean(),
      LeadStage.find({ isActive: true }, '_id name isDefault').lean(),
      User.find(
        {
          isActive: true,
          role: mongoose.trusted({ $in: [ROLES.SALES, ROLES.MANAGER] }),
        },
        '_id name email role'
      ).lean(),
    ]);

    const sourceByName = new Map();
    const sourceById = new Map();
    for (const src of activeSources) {
      sourceByName.set(src.name.trim().toLowerCase(), src);
      sourceById.set(String(src._id), src);
    }

    let fallbackSource = null;
    if (defaultSourceId) {
      fallbackSource = sourceById.get(String(defaultSourceId)) || null;
      if (!fallbackSource) {
        throw new AppError(400, 'Selected defaultSourceId is not an active lead source');
      }
    }

    const stageByName = new Map();
    let defaultStage = null;
    for (const stg of activeStages) {
      stageByName.set(stg.name.trim().toLowerCase(), stg);
      if (stg.isDefault) {
        defaultStage = stg;
      }
    }
    if (!defaultStage) {
      throw new AppError(500, 'No default lead stage configured');
    }

    const assigneeByEmail = new Map();
    for (const u of activeAssignees) {
      assigneeByEmail.set(u.email.trim().toLowerCase(), u);
    }

    const invalidRows = [];
    const duplicateRows = [];
    const candidateRows = [];
    const seenPhones = new Set();
    const seenEmails = new Set();

    for (let i = 0; i < rows.length; i += 1) {
      const rowNum = i + 1;
      const raw = rows[i];
      const rowErrors = [];

      const name = stripLeadingApostrophe(raw.name);
      if (!name) {
        rowErrors.push('Name is required');
      } else if (name.length > 120) {
        rowErrors.push('Name cannot exceed 120 characters');
      }

      const rawPhone = stripLeadingApostrophe(raw.phone);
      let phoneNormalized = '';
      if (!rawPhone) {
        rowErrors.push('Phone is required');
      } else if (SCIENTIFIC_PHONE_REGEX.test(rawPhone)) {
        rowErrors.push(
          'Phone Excel ne scientific format mein badal diya, column ko Text format mein rakho'
        );
      } else {
        const digits = rawPhone.replace(/\D/g, '');
        if (digits.length < 10 || digits.length > 15) {
          rowErrors.push('Phone number must contain between 10 and 15 digits');
        } else {
          phoneNormalized = digits.slice(-10);
        }
      }

      const rawEmail = stripLeadingApostrophe(raw.email);
      let email = null;
      if (rawEmail) {
        const lowered = rawEmail.toLowerCase();
        if (lowered.length > 254 || !EMAIL_REGEX.test(lowered)) {
          rowErrors.push('Please provide a valid email address');
        } else {
          email = lowered;
        }
      }

      const company = stripLeadingApostrophe(raw.company) || null;
      if (company && company.length > 120) {
        rowErrors.push('Company cannot exceed 120 characters');
      }

      const city = stripLeadingApostrophe(raw.city) || null;
      if (city && city.length > 100) {
        rowErrors.push('City cannot exceed 100 characters');
      }

      const notes = stripLeadingApostrophe(raw.notes) || null;
      if (notes && notes.length > 2000) {
        rowErrors.push('Notes cannot exceed 2000 characters');
      }

      const referredBy = stripLeadingApostrophe(raw.referredBy) || null;
      if (referredBy && referredBy.length > 120) {
        rowErrors.push('Referred by cannot exceed 120 characters');
      }

      const sourceName = stripLeadingApostrophe(raw.source);
      let resolvedSource = fallbackSource;
      if (sourceName) {
        resolvedSource = sourceByName.get(sourceName.toLowerCase()) || null;
        if (!resolvedSource) {
          rowErrors.push(`Unknown or inactive source: ${sourceName}`);
        }
      } else if (!fallbackSource) {
        rowErrors.push('Source is required');
      }

      const stageName = stripLeadingApostrophe(raw.stage);
      let resolvedStage = defaultStage;
      if (stageName) {
        resolvedStage = stageByName.get(stageName.toLowerCase()) || null;
        if (!resolvedStage) {
          rowErrors.push(`Unknown or inactive stage: ${stageName}`);
        }
      }

      const assigneeEmail = stripLeadingApostrophe(raw.assignedToEmail);
      let resolvedAssignee = null;
      if (assigneeEmail) {
        resolvedAssignee = assigneeByEmail.get(assigneeEmail.toLowerCase()) || null;
        if (!resolvedAssignee) {
          rowErrors.push(`Assignee not found or inactive: ${assigneeEmail}`);
        }
      }

      if (rowErrors.length > 0) {
        invalidRows.push({ row: rowNum, errors: rowErrors });
        continue;
      }

      if (seenPhones.has(phoneNormalized) || (email && seenEmails.has(email))) {
        duplicateRows.push({
          row: rowNum,
          reason: 'Duplicate phone or email within import file',
        });
        continue;
      }

      seenPhones.add(phoneNormalized);
      if (email) {
        seenEmails.add(email);
      }

      candidateRows.push({
        row: rowNum,
        name,
        phone: rawPhone,
        phoneNormalized,
        email,
        company,
        city,
        notes,
        referredBy,
        sourceId: resolvedSource._id,
        stageId: resolvedStage._id,
        assignee: resolvedAssignee,
      });
    }

    // Check existing leads in DB in chunks
    const dbPhones = new Set();
    const dbEmails = new Set();

    if (candidateRows.length > 0) {
      const uniquePhones = [...new Set(candidateRows.map((r) => r.phoneNormalized))];
      const uniqueEmails = [...new Set(candidateRows.map((r) => r.email).filter(Boolean))];

      const phoneChunks = chunkArray(uniquePhones, DB_DUP_CHUNK_SIZE);
      const emailChunks = chunkArray(uniqueEmails, DB_DUP_CHUNK_SIZE);

      const [existingByPhoneGroups, existingByEmailGroups] = await Promise.all([
        Promise.all(
          phoneChunks.map((chunk) =>
            Lead.find(
              { isDeleted: false, phoneNormalized: mongoose.trusted({ $in: chunk }) },
              'phoneNormalized'
            ).lean()
          )
        ),
        Promise.all(
          emailChunks.map((chunk) =>
            Lead.find(
              { isDeleted: false, email: mongoose.trusted({ $in: chunk }) },
              'email'
            ).lean()
          )
        ),
      ]);

      for (const group of existingByPhoneGroups) {
        for (const doc of group) {
          dbPhones.add(doc.phoneNormalized);
        }
      }
      for (const group of existingByEmailGroups) {
        for (const doc of group) {
          if (doc.email) dbEmails.add(doc.email.toLowerCase());
        }
      }
    }

    const readyRows = [];
    for (const candidate of candidateRows) {
      if (dbPhones.has(candidate.phoneNormalized) || (candidate.email && dbEmails.has(candidate.email))) {
        duplicateRows.push({
          row: candidate.row,
          reason: 'Lead with this phone or email already exists',
        });
      } else {
        readyRows.push(candidate);
      }
    }

    if (dryRun) {
      return sendResponse(res, 200, true, 'Import dry run completed', {
        dryRun: true,
        counts: {
          total: rows.length,
          imported: readyRows.length,
          duplicate: duplicateRows.length,
          invalid: invalidRows.length,
        },
        duplicates: duplicateRows,
        errors: invalidRows,
      });
    }

    const batch = await ImportBatch.create({
      uploadedBy: req.user._id,
      counts: {
        total: rows.length,
        imported: 0,
        duplicate: duplicateRows.length,
        invalid: invalidRows.length,
      },
      status: 'completed',
    });

    const now = new Date();
    const docsToInsert = readyRows.map((item) => ({
      _id: new mongoose.Types.ObjectId(),
      name: item.name,
      phone: item.phone,
      phoneNormalized: item.phoneNormalized,
      email: item.email,
      company: item.company,
      city: item.city,
      notes: item.notes,
      referredBy: item.referredBy,
      source: item.sourceId,
      stage: item.stageId,
      stageChangedAt: now,
      assignedTo: item.assignee ? item.assignee._id : null,
      assignedAt: item.assignee ? now : null,
      assignedBy: item.assignee ? req.user._id : null,
      createdBy: req.user._id,
      createdVia: CREATED_VIA.IMPORT,
      importBatch: batch._id,
      importedInitialStage: item.stageId,
      importedInitialAssignee: item.assignee ? item.assignee._id : null,
    }));

    const failedIndices = new Set();
    if (docsToInsert.length > 0) {
      try {
        await Lead.insertMany(docsToInsert, { ordered: false });
      } catch (err) {
        if (err && Array.isArray(err.writeErrors)) {
          for (const we of err.writeErrors) {
            failedIndices.add(we.index);
            const rowNum = readyRows[we.index] ? readyRows[we.index].row : we.index + 1;
            if (we.code === 11000) {
              duplicateRows.push({
                row: rowNum,
                reason: 'Lead with this phone or email already exists',
              });
            } else {
              invalidRows.push({
                row: rowNum,
                errors: [we.errmsg || 'Failed to insert lead'],
              });
            }
          }
        } else if (err && err.code === 11000) {
          failedIndices.add(0);
          duplicateRows.push({
            row: readyRows[0] ? readyRows[0].row : 1,
            reason: 'Lead with this phone or email already exists',
          });
        } else {
          throw err;
        }
      }
    }

    const insertedEntries = [];
    for (let i = 0; i < readyRows.length; i += 1) {
      if (!failedIndices.has(i)) {
        insertedEntries.push({ row: readyRows[i], doc: docsToInsert[i] });
      }
    }

    batch.counts = {
      total: rows.length,
      imported: insertedEntries.length,
      duplicate: duplicateRows.length,
      invalid: invalidRows.length,
    };
    await batch.save();

    if (insertedEntries.length > 0) {
      const activities = [];
      for (const { row, doc } of insertedEntries) {
        activities.push({
          lead: doc._id,
          actor: req.user._id,
          type: ACTIVITY_TYPES.LEAD_CREATED,
          text: 'Lead imported via CSV',
          meta: {
            createdVia: CREATED_VIA.IMPORT,
            importBatchId: batch._id,
          },
        });
        if (row.assignee) {
          activities.push({
            lead: doc._id,
            actor: req.user._id,
            type: ACTIVITY_TYPES.ASSIGNED,
            text: `Lead assigned to ${row.assignee.name}`,
            meta: {
              to: row.assignee._id,
              toName: row.assignee.name,
              importBatchId: batch._id,
            },
          });
        }
      }

      try {
        await LeadActivity.insertMany(activities, { ordered: false });
      } catch (activityErr) {
        console.error('Failed to record import lead activities:', activityErr.message);
      }
    }

    const populatedBatch = await ImportBatch.findById(batch._id)
      .populate('uploadedBy', 'name email role')
      .populate('undoneBy', 'name email role');

    return sendResponse(res, 201, true, 'Leads import completed', {
      dryRun: false,
      batch: sanitizeImportBatch(populatedBatch),
      counts: batch.counts,
      duplicates: duplicateRows,
      errors: invalidRows,
    });
  } catch (err) {
    return next(err);
  }
}

async function listImportBatches(req, res, next) {
  try {
    const { page, limit } = req.query;
    const skip = (page - 1) * limit;

    const [batches, total] = await Promise.all([
      ImportBatch.find()
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .populate('uploadedBy', 'name email role')
        .populate('undoneBy', 'name email role'),
      ImportBatch.countDocuments(),
    ]);

    return sendResponse(res, 200, true, 'Import batches fetched successfully', {
      batches: batches.map(sanitizeImportBatch),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function undoImportBatch(req, res, next) {
  let session;
  try {
    const { batchId } = req.params;
    const batch = await ImportBatch.findById(batchId);
    if (!batch) {
      throw new AppError(404, 'Import batch not found');
    }
    if (batch.status === 'undone') {
      throw new AppError(409, 'This import batch has already been undone');
    }
    if (Date.now() - batch.createdAt.getTime() > UNDO_WINDOW_MS) {
      throw new AppError(400, 'Undo window of 7 days has expired for this import batch');
    }

    const batchLeads = await Lead.find(
      { importBatch: batch._id, isDeleted: false },
      '_id stage assignedTo importedInitialStage importedInitialAssignee'
    ).lean();

    const untouchedIds = [];
    let skippedTouchedCount = 0;

    if (batchLeads.length > 0) {
      const leadIds = batchLeads.map((l) => l._id);

      const [activityStats, followUpStats] = await Promise.all([
        LeadActivity.aggregate([
          {
            $match: {
              lead: { $in: leadIds },
              isDeleted: false,
            },
          },
          {
            $group: {
              _id: '$lead',
              nonImportCount: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$type',
                        [ACTIVITY_TYPES.LEAD_CREATED, ACTIVITY_TYPES.ASSIGNED],
                      ],
                    },
                    0,
                    1,
                  ],
                },
              },
              createdCount: {
                $sum: {
                  $cond: [{ $eq: ['$type', ACTIVITY_TYPES.LEAD_CREATED] }, 1, 0],
                },
              },
              createdImportMetaCount: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$type', ACTIVITY_TYPES.LEAD_CREATED] },
                        { $eq: ['$meta.createdVia', CREATED_VIA.IMPORT] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              assignedCount: {
                $sum: {
                  $cond: [{ $eq: ['$type', ACTIVITY_TYPES.ASSIGNED] }, 1, 0],
                },
              },
            },
          },
        ]),
        FollowUp.aggregate([
          {
            $match: {
              lead: { $in: leadIds },
            },
          },
          {
            $group: {
              _id: '$lead',
              count: { $sum: 1 },
            },
          },
        ]),
      ]);

      const activityMap = new Map(activityStats.map((s) => [String(s._id), s]));
      const followUpMap = new Map(followUpStats.map((s) => [String(s._id), s.count]));

      for (const lead of batchLeads) {
        const idStr = String(lead._id);
        const stageSame = String(lead.stage) === String(lead.importedInitialStage);
        const assigneeSame =
          String(lead.assignedTo || '') === String(lead.importedInitialAssignee || '');
        const hasFollowUp = (followUpMap.get(idStr) || 0) > 0;
        const act = activityMap.get(idStr);

        const activityUntouched =
          Boolean(act) &&
          act.nonImportCount === 0 &&
          act.createdCount === 1 &&
          act.createdImportMetaCount === 1 &&
          act.assignedCount <= 1;

        if (stageSame && assigneeSame && !hasFollowUp && activityUntouched) {
          untouchedIds.push(lead._id);
        } else {
          skippedTouchedCount += 1;
        }
      }
    }

    session = await mongoose.startSession();
    const now = new Date();
    const sevenDaysAgo = new Date(Date.now() - UNDO_WINDOW_MS);
    let claimedBatch = null;

    await session.withTransaction(async () => {
      claimedBatch = await ImportBatch.findOneAndUpdate(
        {
          _id: batch._id,
          status: 'completed',
          createdAt: mongoose.trusted({ $gte: sevenDaysAgo }),
        },
        {
          $set: {
            status: 'undone',
            undoneAt: now,
            undoneBy: req.user._id,
          },
        },
        { returnDocument: 'after', session }
      );

      if (!claimedBatch) {
        throw new AppError(409, 'This import batch has already been undone or expired');
      }

      if (untouchedIds.length > 0) {
        await Lead.updateMany(
          {
            _id: mongoose.trusted({ $in: untouchedIds }),
            isDeleted: false,
          },
          {
            $set: {
              isDeleted: true,
              deletedAt: now,
              deletedBy: req.user._id,
            },
          },
          { session }
        );

        await FollowUp.updateMany(
          {
            lead: mongoose.trusted({ $in: untouchedIds }),
            status: FOLLOW_UP_STATUSES.PENDING,
            leadIsDeleted: false,
          },
          {
            $set: {
              status: FOLLOW_UP_STATUSES.CANCELLED,
              cancelledAt: now,
              cancelledBy: req.user._id,
              leadIsDeleted: true,
            },
          },
          { session }
        );

        await FollowUp.updateMany(
          {
            lead: mongoose.trusted({ $in: untouchedIds }),
            leadIsDeleted: false,
          },
          { $set: { leadIsDeleted: true } },
          { session }
        );

        await LeadActivity.insertMany(
          untouchedIds.map((leadId) => ({
            lead: leadId,
            actor: req.user._id,
            type: ACTIVITY_TYPES.LEAD_DELETED,
            text: 'Lead deleted via import undo',
            meta: { importBatchId: batch._id },
          })),
          { session }
        );
      }
    });

    const populatedClaimed = await ImportBatch.findById(claimedBatch._id)
      .populate('uploadedBy', 'name email role')
      .populate('undoneBy', 'name email role');

    return sendResponse(res, 200, true, 'Import batch undone successfully', {
      batch: sanitizeImportBatch(populatedClaimed),
      deletedCount: untouchedIds.length,
      skippedTouchedCount,
    });
  } catch (err) {
    return next(err);
  } finally {
    if (session) {
      await session.endSession();
    }
  }
}

async function exportLeads(req, res, next) {
  let cursor = null;
  try {
    const { search, source, stage, assignedTo, createdVia, createdFrom, createdTo } = req.query;

    const andConditions = buildLeadFilterConditions({
      user: req.user,
      search,
      source,
      stage,
      assignedTo,
      createdVia,
      createdFrom,
      createdTo,
      castObjectIds: false,
    });
    const filter = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const maxRows = Number(process.env.EXPORT_MAX_ROWS) || 10000;
    const totalCount = await Lead.countDocuments(filter);
    if (totalCount > maxRows) {
      throw new AppError(
        400,
        `Export limit exceeded: ${totalCount} leads match your filters (max ${maxRows}). Please narrow your filters.`
      );
    }

    console.info(
      JSON.stringify({
        event: 'leads_export',
        userId: String(req.user._id),
        rowCount: totalCount,
        filters: {
          hasSearch: Boolean(search),
          source: source || null,
          stage: stage || null,
          assignedTo: assignedTo || null,
          createdVia: createdVia || null,
          createdFrom: createdFrom || null,
          createdTo: createdTo || null,
        },
      })
    );

    const filename = `leads-${getTodayISTDateString()}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');

    res.write('\uFEFF');
    res.write(
      toCsvRow([
        'Name',
        'Phone',
        'Email',
        'Company',
        'City',
        'Source',
        'Stage',
        'Stage Type',
        'Assigned To',
        'Created At',
        'Stage Changed At',
        'Next Follow-Up At',
        'Notes',
        'Referred By',
      ])
    );

    cursor = Lead.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .populate('source', 'name')
      .populate('stage', 'name type')
      .populate('assignedTo', 'name email')
      .lean()
      .cursor();

    let clientClosed = false;
    const onClose = () => {
      if (!res.writableEnded) {
        clientClosed = true;
        if (cursor) {
          cursor.close().catch(() => {});
        }
      }
    };
    res.on('close', onClose);

    for await (const lead of cursor) {
      if (clientClosed) break;

      const rowLine = toCsvRow([
        lead.name,
        lead.phone,
        lead.email || '',
        lead.company || '',
        lead.city || '',
        lead.source && lead.source.name ? lead.source.name : '',
        lead.stage && lead.stage.name ? lead.stage.name : '',
        lead.stage && lead.stage.type ? lead.stage.type : '',
        lead.assignedTo && lead.assignedTo.name
          ? lead.assignedTo.email
            ? `${lead.assignedTo.name} (${lead.assignedTo.email})`
            : lead.assignedTo.name
          : '',
        formatISTDateTime(lead.createdAt),
        formatISTDateTime(lead.stageChangedAt),
        formatISTDateTime(lead.nextFollowUpAt),
        lead.notes || '',
        lead.referredBy || '',
      ]);

      if (!res.write(rowLine)) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }

    res.off('close', onClose);
    if (!clientClosed) {
      res.end();
    }
  } catch (err) {
    if (cursor) {
      await cursor.close().catch(() => {});
    }
    if (!res.headersSent) {
      return next(err);
    }
    res.destroy(err);
    return undefined;
  }
  return undefined;
}

module.exports = {
  getImportTemplate,
  importLeads,
  listImportBatches,
  undoImportBatch,
  exportLeads,
};
