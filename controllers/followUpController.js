const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const FollowUp = require('../models/FollowUp');
const {
  ACTIVITY_TYPES,
  FOLLOW_UP_STATUSES,
  FOLLOW_UP_TYPES,
  ROLES,
  STAGE_TYPES,
} = require('../config/constants');
const { recordLeadActivity } = require('./leadActivityController');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeFollowUp } = require('../utils/response');

const CLOCK_SKEW_MS = 2 * 60 * 1000;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_LEAD = 20;

function validateDueAtWindow(dueAtDate) {
  const now = Date.now();
  if (dueAtDate.getTime() < now - CLOCK_SKEW_MS) {
    throw new AppError(400, 'dueAt cannot be in the past');
  }
  if (dueAtDate.getTime() > now + ONE_YEAR_MS) {
    throw new AppError(400, 'dueAt cannot be more than 1 year in the future');
  }
}

function addDaysToDateString(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function getISTBuckets(now = new Date()) {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffsetMs);
  const todayStr = istNow.toISOString().slice(0, 10);
  const tomorrowStr = addDaysToDateString(todayStr, 1);
  const day7Str = addDaysToDateString(todayStr, 7);

  const todayEnd = new Date(`${todayStr}T23:59:59.999+05:30`);
  const tomorrowStart = new Date(`${tomorrowStr}T00:00:00.000+05:30`);
  const tomorrowEnd = new Date(`${tomorrowStr}T23:59:59.999+05:30`);
  const next7End = new Date(`${day7Str}T23:59:59.999+05:30`);

  return {
    overdue: { $lt: now },
    today: { $gte: now, $lte: todayEnd },
    tomorrow: { $gte: tomorrowStart, $lte: tomorrowEnd },
    next7days: { $gte: tomorrowStart, $lte: next7End },
  };
}

function populateFollowUp(query) {
  return query
    .populate({
      path: 'lead',
      select: 'name phone stage',
      populate: { path: 'stage', select: 'name color' },
    })
    .populate('assignedTo', 'name email role')
    .populate('createdBy', 'name email role')
    .populate('completedBy', 'name email role')
    .populate('cancelledBy', 'name email role');
}

function isLeadAccessible(user, lead) {
  if (user.role !== ROLES.SALES) return true;
  return Boolean(lead.assignedTo && String(lead.assignedTo) === String(user._id));
}

function isFollowUpAccessible(user, followUp) {
  if (user.role !== ROLES.SALES) return true;
  return Boolean(followUp.assignedTo && String(followUp.assignedTo) === String(user._id));
}

async function createLeadFollowUp(req, res, next) {
  const { id } = req.params;
  const { dueAt, type, note } = req.body;
  const dueAtDate = new Date(dueAt);

  try {
    validateDueAtWindow(dueAtDate);
  } catch (err) {
    return next(err);
  }

  let session;
  let createdFollowUp;
  try {
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      const lead = await Lead.findOne({ _id: id, isDeleted: false })
        .populate('stage', 'type')
        .session(session);

      if (!lead || !isLeadAccessible(req.user, lead)) {
        throw new AppError(404, 'Lead not found');
      }

      if (
        lead.stage &&
        (lead.stage.type === STAGE_TYPES.WON || lead.stage.type === STAGE_TYPES.LOST)
      ) {
        throw new AppError(400, 'Cannot create follow-up for a won or lost lead');
      }

      const pendingCount = await FollowUp.countDocuments({
        lead: lead._id,
        status: FOLLOW_UP_STATUSES.PENDING,
        leadIsDeleted: false,
      }).session(session);

      if (pendingCount >= MAX_PENDING_PER_LEAD) {
        throw new AppError(400, `Maximum ${MAX_PENDING_PER_LEAD} pending follow-ups allowed per lead`);
      }

      const [created] = await FollowUp.create(
        [
          {
            lead: lead._id,
            assignedTo: lead.assignedTo || null,
            createdBy: req.user._id,
            dueAt: dueAtDate,
            type: type || FOLLOW_UP_TYPES.CALL,
            note: note ?? null,
            status: FOLLOW_UP_STATUSES.PENDING,
            leadIsDeleted: false,
          },
        ],
        { session }
      );
      createdFollowUp = created;
    });
  } catch (error) {
    return next(error);
  } finally {
    if (session) {
      await session.endSession();
    }
  }

  await recordLeadActivity({
    leadId: id,
    actorId: req.user._id,
    type: ACTIVITY_TYPES.FOLLOWUP_CREATED,
    meta: {
      followUpId: String(createdFollowUp._id),
      dueAt: createdFollowUp.dueAt,
      type: createdFollowUp.type,
    },
  });

  const populated = await populateFollowUp(FollowUp.findById(createdFollowUp._id));

  return sendResponse(res, 201, true, 'Follow-up created successfully', {
    followUp: sanitizeFollowUp(populated),
  });
}

async function listLeadFollowUps(req, res, next) {
  try {
    const { id } = req.params;
    const { status } = req.query;

    const lead = await Lead.findOne({ _id: id, isDeleted: false }, '_id assignedTo');
    if (!lead || !isLeadAccessible(req.user, lead)) {
      return next(new AppError(404, 'Lead not found'));
    }

    const filter = { lead: lead._id, leadIsDeleted: false };
    if (status) {
      filter.status = status;
    }

    const followUps = await populateFollowUp(
      FollowUp.find(filter).sort({ dueAt: 1, _id: 1 })
    );

    followUps.sort((a, b) => {
      const aPending = a.status === FOLLOW_UP_STATUSES.PENDING ? 0 : 1;
      const bPending = b.status === FOLLOW_UP_STATUSES.PENDING ? 0 : 1;
      if (aPending !== bPending) return aPending - bPending;
      return new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
    });

    return sendResponse(res, 200, true, 'Lead follow-ups fetched successfully', {
      followUps: followUps.map(sanitizeFollowUp),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateFollowUp(req, res, next) {
  try {
    const { id } = req.params;
    const { dueAt, type, note } = req.body;

    let dueAtDate;
    if (dueAt !== undefined) {
      dueAtDate = new Date(dueAt);
      validateDueAtWindow(dueAtDate);
    }

    const followUp = await FollowUp.findOne({ _id: id, leadIsDeleted: false });
    if (!followUp || !isFollowUpAccessible(req.user, followUp)) {
      return next(new AppError(404, 'Follow-up not found'));
    }

    if (followUp.status !== FOLLOW_UP_STATUSES.PENDING) {
      return next(new AppError(400, 'Only pending follow-ups can be updated'));
    }

    if (dueAtDate !== undefined) followUp.dueAt = dueAtDate;
    if (type !== undefined) followUp.type = type;
    if (note !== undefined) followUp.note = note;

    await followUp.save();

    await recordLeadActivity({
      leadId: followUp.lead,
      actorId: req.user._id,
      type: ACTIVITY_TYPES.FOLLOWUP_UPDATED,
      meta: {
        followUpId: String(followUp._id),
        dueAt: followUp.dueAt,
        type: followUp.type,
      },
    });

    const populated = await populateFollowUp(FollowUp.findById(followUp._id));

    return sendResponse(res, 200, true, 'Follow-up updated successfully', {
      followUp: sanitizeFollowUp(populated),
    });
  } catch (error) {
    return next(error);
  }
}

async function completeFollowUp(req, res, next) {
  try {
    const { id } = req.params;
    const { outcome } = req.body;

    const filter = {
      _id: id,
      status: FOLLOW_UP_STATUSES.PENDING,
      leadIsDeleted: false,
    };
    if (req.user.role === ROLES.SALES) {
      filter.assignedTo = req.user._id;
    }

    const updated = await FollowUp.findOneAndUpdate(
      filter,
      {
        $set: {
          status: FOLLOW_UP_STATUSES.DONE,
          completedAt: new Date(),
          completedBy: req.user._id,
          outcome: outcome ?? null,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      const existing = await FollowUp.findById(id);
      if (!existing || existing.leadIsDeleted || !isFollowUpAccessible(req.user, existing)) {
        return next(new AppError(404, 'Follow-up not found'));
      }
      return next(new AppError(409, `Follow-up is already ${existing.status}`));
    }

    await recordLeadActivity({
      leadId: updated.lead,
      actorId: req.user._id,
      type: ACTIVITY_TYPES.FOLLOWUP_COMPLETED,
      meta: {
        followUpId: String(updated._id),
        dueAt: updated.dueAt,
        type: updated.type,
      },
    });

    const populated = await populateFollowUp(FollowUp.findById(updated._id));

    return sendResponse(res, 200, true, 'Follow-up completed successfully', {
      followUp: sanitizeFollowUp(populated),
    });
  } catch (error) {
    return next(error);
  }
}

async function cancelFollowUp(req, res, next) {
  try {
    const { id } = req.params;

    const filter = {
      _id: id,
      status: FOLLOW_UP_STATUSES.PENDING,
      leadIsDeleted: false,
    };
    if (req.user.role === ROLES.SALES) {
      filter.assignedTo = req.user._id;
    }

    const updated = await FollowUp.findOneAndUpdate(
      filter,
      {
        $set: {
          status: FOLLOW_UP_STATUSES.CANCELLED,
          cancelledAt: new Date(),
          cancelledBy: req.user._id,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      const existing = await FollowUp.findById(id);
      if (!existing || existing.leadIsDeleted || !isFollowUpAccessible(req.user, existing)) {
        return next(new AppError(404, 'Follow-up not found'));
      }
      return next(new AppError(409, `Follow-up is already ${existing.status}`));
    }

    await recordLeadActivity({
      leadId: updated.lead,
      actorId: req.user._id,
      type: ACTIVITY_TYPES.FOLLOWUP_CANCELLED,
      meta: {
        followUpId: String(updated._id),
        dueAt: updated.dueAt,
        type: updated.type,
      },
    });

    const populated = await populateFollowUp(FollowUp.findById(updated._id));

    return sendResponse(res, 200, true, 'Follow-up cancelled successfully', {
      followUp: sanitizeFollowUp(populated),
    });
  } catch (error) {
    return next(error);
  }
}

async function listGlobalFollowUps(req, res, next) {
  try {
    const { status, when, assignedTo, page, limit } = req.query;

    const filter = {
      leadIsDeleted: false,
      status,
    };

    if (req.user.role === ROLES.SALES) {
      filter.assignedTo = req.user._id;
    } else if (assignedTo === 'unassigned') {
      filter.assignedTo = null;
    } else if (assignedTo) {
      filter.assignedTo = assignedTo;
    }

    if (when && when !== 'all') {
      const buckets = getISTBuckets(new Date());
      filter.dueAt = mongoose.trusted(buckets[when]);
    }

    const sortOption =
      status === FOLLOW_UP_STATUSES.DONE
        ? { completedAt: -1, _id: -1 }
        : { dueAt: 1, _id: 1 };

    const skip = (page - 1) * limit;

    const [followUps, total] = await Promise.all([
      populateFollowUp(FollowUp.find(filter).sort(sortOption).skip(skip).limit(limit)),
      FollowUp.countDocuments(filter),
    ]);

    return sendResponse(res, 200, true, 'Follow-ups fetched successfully', {
      followUps: followUps.map(sanitizeFollowUp),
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

async function getFollowUpSummary(req, res, next) {
  try {
    const baseFilter = {
      status: FOLLOW_UP_STATUSES.PENDING,
      leadIsDeleted: false,
    };
    if (req.user.role === ROLES.SALES) {
      baseFilter.assignedTo = req.user._id;
    }

    const buckets = getISTBuckets(new Date());

    const [overdue, today, next7days] = await Promise.all([
      FollowUp.countDocuments({ ...baseFilter, dueAt: mongoose.trusted(buckets.overdue) }),
      FollowUp.countDocuments({ ...baseFilter, dueAt: mongoose.trusted(buckets.today) }),
      FollowUp.countDocuments({ ...baseFilter, dueAt: mongoose.trusted(buckets.next7days) }),
    ]);

    return sendResponse(res, 200, true, 'Follow-up summary fetched successfully', {
      overdue,
      today,
      next7days,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createLeadFollowUp,
  listLeadFollowUps,
  updateFollowUp,
  completeFollowUp,
  cancelFollowUp,
  listGlobalFollowUps,
  getFollowUpSummary,
};
