const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const LeadActivity = require('../models/LeadActivity');
const FollowUp = require('../models/FollowUp');
const User = require('../models/User');
const {
  ROLES,
  CREATED_VIA,
  ACTIVITY_TYPES,
  STAGE_TYPES,
  FOLLOW_UP_STATUSES,
} = require('../config/constants');
const { recordLeadActivity } = require('./leadActivityController');
const { AppError } = require('../middleware/errorHandler');
const {
  sendResponse,
  sanitizeLead,
  sanitizeBoardLeadCard,
} = require('../utils/response');

const UPDATABLE_LEAD_FIELDS = Object.freeze([
  'name',
  'phone',
  'email',
  'company',
  'city',
  'notes',
  'referredBy',
]);

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw new AppError(400, 'Phone number must contain between 10 and 15 digits');
  }
  return digits.slice(-10);
}

function populateLead(query) {
  return query
    .populate('source', 'name')
    .populate('stage', 'name color type isDefault')
    .populate('assignedTo', 'name email role')
    .populate('assignedBy', 'name email role')
    .populate('createdBy', 'name email role');
}

function isLeadOwner(user, lead) {
  if (user.role !== ROLES.SALES) return true;
  const userId = String(user._id);
  const assignedId = lead.assignedTo ? String(lead.assignedTo._id || lead.assignedTo) : null;
  return assignedId === userId;
}

function buildDuplicateError(userRole, existingLead, fieldLabel) {
  if (userRole === ROLES.SALES || !existingLead) {
    return new AppError(409, `A lead with this ${fieldLabel} already exists`, null);
  }
  return new AppError(409, `A lead with this ${fieldLabel} already exists`, {
    existingLead: {
      id: String(existingLead._id),
      name: existingLead.name,
    },
  });
}

async function checkDuplicates({ phoneNormalized, email, excludeId, userRole }) {
  if (phoneNormalized) {
    const phoneDup = await Lead.findOne({ phoneNormalized, isDeleted: false }, '_id name');
    if (phoneDup && String(phoneDup._id) !== String(excludeId || '')) {
      throw buildDuplicateError(userRole, phoneDup, 'phone number');
    }
  }

  if (email) {
    const emailDup = await Lead.findOne({ email, isDeleted: false }, '_id name');
    if (emailDup && String(emailDup._id) !== String(excludeId || '')) {
      throw buildDuplicateError(userRole, emailDup, 'email');
    }
  }
}

async function handleDuplicateKeyRace(error, { phoneNormalized, email, userRole }) {
  const key = error.keyPattern ? Object.keys(error.keyPattern)[0] : '';
  const isEmailKey = key === 'email';
  const query =
    isEmailKey && email ? { email, isDeleted: false } : { phoneNormalized, isDeleted: false };
  const existing = await Lead.findOne(query, '_id name');
  return buildDuplicateError(userRole, existing, isEmailKey ? 'email' : 'phone number');
}

async function createLead(req, res, next) {
  try {
    const {
      name,
      phone,
      email,
      company,
      city,
      notes,
      source,
      stage,
      assignedTo,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      referrer,
      landingPage,
      referredBy,
      createdVia,
      firstTouch,
      lastTouch,
    } = req.body;

    if (req.user.role === ROLES.SALES && assignedTo !== undefined) {
      return next(new AppError(400, 'Sales users cannot specify assignedTo'));
    }

    const phoneNormalized = normalizePhone(phone);
    const normalizedEmail = email ? email.trim().toLowerCase() : null;

    const sourceDoc = await LeadSource.findById(source);
    if (!sourceDoc || !sourceDoc.isActive) {
      return next(new AppError(400, 'Selected lead source does not exist or is inactive'));
    }

    let stageDoc;
    if (stage) {
      stageDoc = await LeadStage.findById(stage);
      if (!stageDoc || !stageDoc.isActive) {
        return next(new AppError(400, 'Selected lead stage does not exist or is inactive'));
      }
    } else {
      stageDoc = await LeadStage.findOne({ isDefault: true, isActive: true });
      if (!stageDoc) {
        return next(new AppError(400, 'No active default lead stage is configured'));
      }
    }

    let resolvedAssignedTo = null;
    let resolvedAssignedToName = null;
    if (req.user.role === ROLES.SALES) {
      resolvedAssignedTo = req.user._id;
      resolvedAssignedToName = req.user.name;
    } else if (assignedTo) {
      const targetUser = await resolveAssignableUser(assignedTo);
      resolvedAssignedTo = targetUser.id;
      resolvedAssignedToName = targetUser.name;
    }

    await checkDuplicates({
      phoneNormalized,
      email: normalizedEmail,
      userRole: req.user.role,
    });

    let created;
    try {
      created = await Lead.create({
        name,
        phone,
        phoneNormalized,
        email: normalizedEmail,
        company: company ?? null,
        city: city ?? null,
        notes: notes ?? null,
        source: sourceDoc._id,
        stage: stageDoc._id,
        stageChangedAt: new Date(),
        assignedTo: resolvedAssignedTo,
        assignedAt: resolvedAssignedTo ? new Date() : null,
        assignedBy: resolvedAssignedTo ? req.user._id : null,
        createdBy: req.user._id,
        utmSource: utmSource ?? null,
        utmMedium: utmMedium ?? null,
        utmCampaign: utmCampaign ?? null,
        utmContent: utmContent ?? null,
        referrer: referrer ?? null,
        landingPage: landingPage ?? null,
        referredBy: referredBy ?? null,
        createdVia: createdVia || CREATED_VIA.MANUAL,
        firstTouch: firstTouch ?? null,
        lastTouch: lastTouch ?? null,
      });
    } catch (err) {
      if (err && err.code === 11000) {
        return next(
          await handleDuplicateKeyRace(err, {
            phoneNormalized,
            email: normalizedEmail,
            userRole: req.user.role,
          })
        );
      }
      throw err;
    }

    await recordLeadActivity({
      leadId: created._id,
      actorId: req.user._id,
      type: ACTIVITY_TYPES.LEAD_CREATED,
      meta: {
        createdVia: created.createdVia,
        sourceName: sourceDoc.name,
        stageName: stageDoc.name,
      },
    });

    if (resolvedAssignedTo) {
      await recordLeadActivity({
        leadId: created._id,
        actorId: req.user._id,
        type: ACTIVITY_TYPES.ASSIGNED,
        meta: {
          fromUserId: null,
          fromUserName: null,
          toUserId: String(resolvedAssignedTo),
          toUserName: resolvedAssignedToName,
        },
      });
    }

    const populated = await populateLead(Lead.findById(created._id));

    return sendResponse(res, 201, true, 'Lead created successfully', {
      lead: sanitizeLead(populated),
    });
  } catch (error) {
    return next(error);
  }
}

function buildLeadFilterConditions({
  user,
  search,
  source,
  stage,
  assignedTo,
  createdVia,
  createdFrom,
  createdTo,
  castObjectIds = false,
}) {
  if (createdFrom && createdTo && createdFrom > createdTo) {
    throw new AppError(400, 'createdFrom cannot be after createdTo');
  }

  const toId = (val) => (castObjectIds ? new mongoose.Types.ObjectId(String(val)) : val);
  const andConditions = [{ isDeleted: false }];

  if (user.role === ROLES.SALES) {
    andConditions.push({ assignedTo: toId(user._id) });
  }

  if (search) {
    const escaped = escapeRegex(search);
    const textRegex = new RegExp(escaped, 'i');
    const searchOr = [
      { name: textRegex },
      { company: textRegex },
      { email: textRegex },
      { phone: textRegex },
    ];

    const digits = search.replace(/\D/g, '');
    if (digits.length >= 3) {
      const normalizedDigits = digits.length > 10 ? digits.slice(-10) : digits;
      searchOr.push({ phoneNormalized: new RegExp(escapeRegex(normalizedDigits), 'i') });
    }

    andConditions.push({ $or: searchOr });
  }

  if (source) {
    andConditions.push({ source: toId(source) });
  }

  if (stage) {
    andConditions.push({ stage: toId(stage) });
  }

  if (assignedTo === 'unassigned') {
    andConditions.push({ assignedTo: null });
  } else if (assignedTo) {
    andConditions.push({ assignedTo: toId(assignedTo) });
  }

  if (createdVia) {
    andConditions.push({ createdVia });
  }

  if (createdFrom || createdTo) {
    const dateRange = {};
    if (createdFrom) {
      dateRange.$gte = new Date(`${createdFrom}T00:00:00.000+05:30`);
    }
    if (createdTo) {
      dateRange.$lte = new Date(`${createdTo}T23:59:59.999+05:30`);
    }
    andConditions.push({
      createdAt: castObjectIds ? dateRange : mongoose.trusted(dateRange),
    });
  }

  return andConditions;
}

async function listLeads(req, res, next) {
  try {
    const {
      search,
      source,
      stage,
      assignedTo,
      createdVia,
      createdFrom,
      createdTo,
      sort,
      order,
      page,
      limit,
    } = req.query;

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
    const sortDir = order === 'asc' ? 1 : -1;
    const skip = (page - 1) * limit;

    let findQuery = populateLead(
      Lead.find(filter)
        .sort({ [sort]: sortDir, _id: sortDir })
        .skip(skip)
        .limit(limit)
    );

    if (sort === 'name') {
      findQuery = findQuery.collation({ locale: 'en', strength: 2 });
    }

    const [leads, total] = await Promise.all([findQuery, Lead.countDocuments(filter)]);

    return sendResponse(res, 200, true, 'Leads fetched successfully', {
      leads: leads.map(sanitizeLead),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function getLeadsBoard(req, res, next) {
  try {
    const {
      search,
      source,
      assignedTo,
      createdVia,
      createdFrom,
      createdTo,
      perStage,
      stage,
      page,
    } = req.query;

    if (page !== undefined && !stage) {
      return next(new AppError(400, 'page parameter requires stage parameter'));
    }

    const resolvedPage = page || 1;
    const skip = (resolvedPage - 1) * perStage;

    const aggAndConditions = buildLeadFilterConditions({
      user: req.user,
      search,
      source,
      stage,
      assignedTo,
      createdVia,
      createdFrom,
      createdTo,
      castObjectIds: true,
    });
    const aggMatch =
      aggAndConditions.length === 1 ? aggAndConditions[0] : { $and: aggAndConditions };

    let columnsStages = [];
    if (stage) {
      const targetStage = await LeadStage.findById(stage);
      if (!targetStage) {
        return next(new AppError(404, 'Lead stage not found'));
      }
      columnsStages = [targetStage];
    }

    const [totalsAgg, allStages] = await Promise.all([
      Lead.aggregate([
        { $match: aggMatch },
        { $group: { _id: '$stage', total: { $sum: 1 } } },
      ]),
      stage ? Promise.resolve(columnsStages) : LeadStage.find({}).sort({ sortOrder: 1, createdAt: 1 }),
    ]);

    const totalMap = new Map(totalsAgg.map((row) => [String(row._id), row.total]));

    if (!stage) {
      columnsStages = allStages.filter(
        (s) => s.isActive || (totalMap.get(String(s._id)) || 0) > 0
      );
    }

    const findBaseConditions = buildLeadFilterConditions({
      user: req.user,
      search,
      source,
      assignedTo,
      createdVia,
      createdFrom,
      createdTo,
      castObjectIds: false,
    });

    const stageLeadsLists = await Promise.all(
      columnsStages.map((stageDoc) => {
        const total = totalMap.get(String(stageDoc._id)) || 0;
        if (total === 0) return Promise.resolve([]);
        return Lead.find({ $and: [...findBaseConditions, { stage: stageDoc._id }] })
          .sort({ stageChangedAt: -1, _id: -1 })
          .skip(skip)
          .limit(perStage)
          .populate('source', 'name')
          .populate('assignedTo', 'name');
      })
    );

    const allLeadIds = stageLeadsLists.flat().map((l) => l._id);

    const followUpAgg =
      allLeadIds.length > 0
        ? await FollowUp.aggregate([
            {
              $match: {
                lead: { $in: allLeadIds },
                status: FOLLOW_UP_STATUSES.PENDING,
                leadIsDeleted: false,
              },
            },
            {
              $group: {
                _id: '$lead',
                nextFollowUpAt: { $min: '$dueAt' },
              },
            },
          ])
        : [];

    const followUpMap = new Map(
      followUpAgg.map((row) => [String(row._id), { nextFollowUpAt: row.nextFollowUpAt }])
    );

    const columns = columnsStages.map((stageDoc, idx) => {
      const total = totalMap.get(String(stageDoc._id)) || 0;
      const rawLeads = stageLeadsLists[idx];
      return {
        stage: {
          id: String(stageDoc._id),
          name: stageDoc.name,
          color: stageDoc.color,
          type: stageDoc.type,
          isDefault: Boolean(stageDoc.isDefault),
          isActive: Boolean(stageDoc.isActive),
        },
        total,
        hasMore: skip + rawLeads.length < total,
        leads: rawLeads.map((l) =>
          sanitizeBoardLeadCard(l, followUpMap.get(String(l._id)) || null)
        ),
      };
    });

    return sendResponse(res, 200, true, 'Lead board fetched successfully', {
      columns,
    });
  } catch (error) {
    return next(error);
  }
}

async function getLeadById(req, res, next) {
  try {
    const { id } = req.params;

    const lead = await populateLead(Lead.findOne({ _id: id, isDeleted: false }));
    if (!lead || !isLeadOwner(req.user, lead)) {
      return next(new AppError(404, 'Lead not found'));
    }

    return sendResponse(res, 200, true, 'Lead fetched successfully', {
      lead: sanitizeLead(lead),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateLead(req, res, next) {
  try {
    const { id } = req.params;
    const { name, phone, email, company, city, notes, referredBy } = req.body;

    const lead = await Lead.findOne({ _id: id, isDeleted: false });
    if (!lead || !isLeadOwner(req.user, lead)) {
      return next(new AppError(404, 'Lead not found'));
    }

    let nextPhoneNormalized = lead.phoneNormalized;
    let checkPhone = false;
    if (phone !== undefined) {
      nextPhoneNormalized = normalizePhone(phone);
      if (nextPhoneNormalized !== lead.phoneNormalized) {
        checkPhone = true;
      }
    }

    let nextEmail = lead.email;
    let checkEmail = false;
    if (email !== undefined) {
      nextEmail = email ? email.trim().toLowerCase() : null;
      if (nextEmail && nextEmail !== lead.email) {
        checkEmail = true;
      }
    }

    if (checkPhone || checkEmail) {
      await checkDuplicates({
        phoneNormalized: checkPhone ? nextPhoneNormalized : null,
        email: checkEmail ? nextEmail : null,
        excludeId: lead._id,
        userRole: req.user.role,
      });
    }

    const changedSet = new Set();

    if (name !== undefined && name !== lead.name) {
      lead.name = name;
      changedSet.add('name');
    }
    if (phone !== undefined && (phone !== lead.phone || nextPhoneNormalized !== lead.phoneNormalized)) {
      lead.phone = phone;
      lead.phoneNormalized = nextPhoneNormalized;
      changedSet.add('phone');
    }
    if (email !== undefined && nextEmail !== lead.email) {
      lead.email = nextEmail;
      changedSet.add('email');
    }
    if (company !== undefined && company !== lead.company) {
      lead.company = company;
      changedSet.add('company');
    }
    if (city !== undefined && city !== lead.city) {
      lead.city = city;
      changedSet.add('city');
    }
    if (notes !== undefined && notes !== lead.notes) {
      lead.notes = notes;
      changedSet.add('notes');
    }
    if (referredBy !== undefined && referredBy !== lead.referredBy) {
      lead.referredBy = referredBy;
      changedSet.add('referredBy');
    }

    const changedFields = UPDATABLE_LEAD_FIELDS.filter((field) => changedSet.has(field));

    try {
      await lead.save();
    } catch (err) {
      if (err && err.code === 11000) {
        return next(
          await handleDuplicateKeyRace(err, {
            phoneNormalized: nextPhoneNormalized,
            email: nextEmail,
            userRole: req.user.role,
          })
        );
      }
      throw err;
    }

    if (changedFields.length > 0) {
      await recordLeadActivity({
        leadId: lead._id,
        actorId: req.user._id,
        type: ACTIVITY_TYPES.LEAD_UPDATED,
        meta: { changedFields },
      });
    }

    const populated = await populateLead(Lead.findById(lead._id));

    return sendResponse(res, 200, true, 'Lead updated successfully', {
      lead: sanitizeLead(populated),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateLeadStage(req, res, next) {
  try {
    const { id } = req.params;
    const { stage } = req.body;

    const stageDoc = await LeadStage.findById(stage);
    if (!stageDoc || !stageDoc.isActive) {
      return next(new AppError(400, 'Selected lead stage does not exist or is inactive'));
    }

    const filter = {
      _id: id,
      isDeleted: false,
      stage: mongoose.trusted({ $ne: stageDoc._id }),
    };
    if (req.user.role === ROLES.SALES) {
      filter.assignedTo = req.user._id;
    }

    const previousLead = await Lead.findOneAndUpdate(
      filter,
      { $set: { stage: stageDoc._id, stageChangedAt: new Date() } },
      { returnDocument: 'before' }
    );

    if (!previousLead) {
      const existing = await Lead.findOne({ _id: id, isDeleted: false });
      if (!existing || !isLeadOwner(req.user, existing)) {
        return next(new AppError(404, 'Lead not found'));
      }
    } else {
      const fromStageDoc = await LeadStage.findById(previousLead.stage, 'name');
      await recordLeadActivity({
        leadId: previousLead._id,
        actorId: req.user._id,
        type: ACTIVITY_TYPES.STAGE_CHANGED,
        meta: {
          fromStageId: String(previousLead.stage),
          fromStageName: fromStageDoc?.name || null,
          toStageId: String(stageDoc._id),
          toStageName: stageDoc.name,
        },
      });

      if (stageDoc.type === STAGE_TYPES.WON || stageDoc.type === STAGE_TYPES.LOST) {
        const pendingFollowUps = await FollowUp.find(
          {
            lead: previousLead._id,
            status: FOLLOW_UP_STATUSES.PENDING,
            leadIsDeleted: false,
          },
          '_id dueAt type'
        );

        if (pendingFollowUps.length > 0) {
          await FollowUp.updateMany(
            {
              lead: previousLead._id,
              status: FOLLOW_UP_STATUSES.PENDING,
              leadIsDeleted: false,
            },
            {
              $set: {
                status: FOLLOW_UP_STATUSES.CANCELLED,
                cancelledAt: new Date(),
                cancelledBy: req.user._id,
              },
            }
          );

          await Promise.all(
            pendingFollowUps.map((fu) =>
              recordLeadActivity({
                leadId: previousLead._id,
                actorId: req.user._id,
                type: ACTIVITY_TYPES.FOLLOWUP_CANCELLED,
                meta: {
                  followUpId: String(fu._id),
                  dueAt: fu.dueAt,
                  type: fu.type,
                },
              })
            )
          );
        }
      }
    }

    const populated = await populateLead(Lead.findById(id));

    return sendResponse(res, 200, true, 'Lead stage updated successfully', {
      lead: sanitizeLead(populated),
    });
  } catch (error) {
    return next(error);
  }
}

async function softDeleteLead(req, res, next) {
  const { id } = req.params;
  let session;
  try {
    session = await mongoose.startSession();
    const now = new Date();

    await session.withTransaction(async () => {
      const deletedLead = await Lead.findOneAndUpdate(
        { _id: id, isDeleted: false },
        {
          $set: {
            isDeleted: true,
            deletedAt: now,
            deletedBy: req.user._id,
          },
        },
        { returnDocument: 'after', session }
      );

      if (!deletedLead) {
        throw new AppError(404, 'Lead not found');
      }

      await FollowUp.updateMany(
        {
          lead: deletedLead._id,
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
        { lead: deletedLead._id, leadIsDeleted: false },
        { $set: { leadIsDeleted: true } },
        { session }
      );
    });

    await recordLeadActivity({
      leadId: id,
      actorId: req.user._id,
      type: ACTIVITY_TYPES.LEAD_DELETED,
      meta: null,
    });

    return sendResponse(res, 200, true, 'Lead deleted successfully', null);
  } catch (error) {
    return next(error);
  } finally {
    if (session) {
      await session.endSession();
    }
  }
}

async function resolveAssignableUser(assignedTo) {
  if (assignedTo === null) return null;
  const targetUser = await User.findById(assignedTo, 'name role isActive');
  if (!targetUser || !targetUser.isActive) {
    throw new AppError(400, 'Assigned user does not exist or is inactive');
  }
  if (targetUser.role !== ROLES.SALES && targetUser.role !== ROLES.MANAGER) {
    throw new AppError(400, 'Leads can only be assigned to sales or manager users');
  }
  return { id: targetUser._id, name: targetUser.name };
}

async function assignLead(req, res, next) {
  try {
    const { id } = req.params;
    const { assignedTo } = req.body;

    const resolvedUser = await resolveAssignableUser(assignedTo);
    const resolvedAssignedTo = resolvedUser ? resolvedUser.id : null;

    const filter =
      resolvedAssignedTo === null
        ? { _id: id, isDeleted: false, assignedTo: mongoose.trusted({ $ne: null }) }
        : {
            _id: id,
            isDeleted: false,
            assignedTo: mongoose.trusted({ $ne: resolvedAssignedTo }),
          };

    const update =
      resolvedAssignedTo === null
        ? { assignedTo: null, assignedAt: null, assignedBy: null }
        : {
            assignedTo: resolvedAssignedTo,
            assignedAt: new Date(),
            assignedBy: req.user._id,
          };

    const previousLead = await Lead.findOneAndUpdate(
      filter,
      { $set: update },
      { returnDocument: 'before' }
    );

    if (!previousLead) {
      const existing = await Lead.findOne({ _id: id, isDeleted: false });
      if (!existing) {
        return next(new AppError(404, 'Lead not found'));
      }
    } else {
      await FollowUp.updateMany(
        { lead: previousLead._id, leadIsDeleted: false },
        { $set: { assignedTo: resolvedAssignedTo } }
      );

      const fromUserId = previousLead.assignedTo ? String(previousLead.assignedTo) : null;
      const fromUser = fromUserId ? await User.findById(fromUserId, 'name') : null;

      await recordLeadActivity({
        leadId: previousLead._id,
        actorId: req.user._id,
        type: resolvedAssignedTo ? ACTIVITY_TYPES.ASSIGNED : ACTIVITY_TYPES.UNASSIGNED,
        meta: {
          fromUserId,
          fromUserName: fromUser?.name || null,
          toUserId: resolvedAssignedTo ? String(resolvedAssignedTo) : null,
          toUserName: resolvedUser ? resolvedUser.name : null,
        },
      });
    }

    const populated = await populateLead(Lead.findById(id));

    return sendResponse(
      res,
      200,
      true,
      resolvedAssignedTo === null
        ? 'Lead unassigned successfully'
        : 'Lead assigned successfully',
      { lead: sanitizeLead(populated) }
    );
  } catch (error) {
    return next(error);
  }
}

async function bulkAssignLeads(req, res, next) {
  const { leadIds, assignedTo } = req.body;

  if (new Set(leadIds).size !== leadIds.length) {
    return next(new AppError(400, 'leadIds must not contain duplicate lead IDs'));
  }

  let session;
  try {
    const resolvedUser = await resolveAssignableUser(assignedTo);
    const resolvedAssignedTo = resolvedUser ? resolvedUser.id : null;
    session = await mongoose.startSession();

    let summary = { matchedCount: 0, updatedCount: 0 };

    await session.withTransaction(async () => {
      const existingLeads = await Lead.find(
        { _id: mongoose.trusted({ $in: leadIds }), isDeleted: false },
        '_id assignedTo'
      ).session(session);

      if (existingLeads.length !== leadIds.length) {
        throw new AppError(404, 'One or more leads were not found');
      }

      const leadsToUpdate = existingLeads.filter((l) => {
        if (resolvedAssignedTo === null) return l.assignedTo !== null;
        return String(l.assignedTo || '') !== String(resolvedAssignedTo);
      });

      if (leadsToUpdate.length > 0) {
        const idsToUpdate = leadsToUpdate.map((l) => l._id);
        const updatePayload =
          resolvedAssignedTo === null
            ? { assignedTo: null, assignedAt: null, assignedBy: null }
            : {
                assignedTo: resolvedAssignedTo,
                assignedAt: new Date(),
                assignedBy: req.user._id,
              };

        const result = await Lead.updateMany(
          { _id: mongoose.trusted({ $in: idsToUpdate }), isDeleted: false },
          { $set: updatePayload },
          { session }
        );

        if (result.matchedCount !== idsToUpdate.length) {
          throw new AppError(409, 'Concurrent modification detected during bulk assignment');
        }

        const uniqueFromIds = [
          ...new Set(
            leadsToUpdate
              .map((l) => (l.assignedTo ? String(l.assignedTo) : null))
              .filter(Boolean)
          ),
        ];

        const fromUsers =
          uniqueFromIds.length > 0
            ? await User.find(
                { _id: mongoose.trusted({ $in: uniqueFromIds }) },
                'name'
              ).session(session)
            : [];
        const fromUserNameMap = new Map(fromUsers.map((u) => [String(u._id), u.name]));

        const activityDocs = leadsToUpdate.map((l) => {
          const fromId = l.assignedTo ? String(l.assignedTo) : null;
          return {
            lead: l._id,
            actor: req.user._id,
            type: resolvedAssignedTo ? ACTIVITY_TYPES.ASSIGNED : ACTIVITY_TYPES.UNASSIGNED,
            text: null,
            meta: {
              fromUserId: fromId,
              fromUserName: fromId ? fromUserNameMap.get(fromId) || null : null,
              toUserId: resolvedAssignedTo ? String(resolvedAssignedTo) : null,
              toUserName: resolvedUser ? resolvedUser.name : null,
            },
          };
        });

        await LeadActivity.insertMany(activityDocs, { session });

        await FollowUp.updateMany(
          { lead: mongoose.trusted({ $in: idsToUpdate }), leadIsDeleted: false },
          { $set: { assignedTo: resolvedAssignedTo } },
          { session }
        );
      }

      summary = {
        matchedCount: existingLeads.length,
        updatedCount: leadsToUpdate.length,
      };
    });

    return sendResponse(res, 200, true, 'Bulk lead assignment completed', summary);
  } catch (error) {
    return next(error);
  } finally {
    if (session) {
      await session.endSession();
    }
  }
}

module.exports = {
  createLead,
  listLeads,
  getLeadsBoard,
  getLeadById,
  updateLead,
  updateLeadStage,
  softDeleteLead,
  assignLead,
  bulkAssignLeads,
  buildLeadFilterConditions,
  escapeRegex,
};
