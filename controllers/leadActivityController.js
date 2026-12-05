const Lead = require('../models/Lead');
const LeadActivity = require('../models/LeadActivity');
const { ACTIVITY_TYPES, ROLES } = require('../config/constants');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeLeadActivity } = require('../utils/response');

function isLeadAccessible(user, lead) {
  if (user.role !== ROLES.SALES) return true;
  return Boolean(lead.assignedTo && String(lead.assignedTo) === String(user._id));
}

/**
 * Append a system activity without failing the parent request on error.
 */
async function recordLeadActivity({ leadId, actorId, type, text = null, meta = null }) {
  try {
    await LeadActivity.create({
      lead: leadId,
      actor: actorId,
      type,
      text,
      meta,
    });
  } catch (error) {
    console.error(`Failed to record lead activity (${type}):`, error.message);
  }
}

async function addLeadNote(req, res, next) {
  try {
    const { id } = req.params;
    const { text } = req.body;

    const lead = await Lead.findOne({ _id: id, isDeleted: false }, '_id assignedTo');
    if (!lead || !isLeadAccessible(req.user, lead)) {
      return next(new AppError(404, 'Lead not found'));
    }

    const created = await LeadActivity.create({
      lead: lead._id,
      actor: req.user._id,
      type: ACTIVITY_TYPES.NOTE,
      text,
      meta: null,
    });

    const populated = await LeadActivity.findById(created._id).populate('actor', 'name role');

    return sendResponse(res, 201, true, 'Note added successfully', {
      activity: sanitizeLeadActivity(populated),
    });
  } catch (error) {
    return next(error);
  }
}

async function getLeadTimeline(req, res, next) {
  try {
    const { id } = req.params;
    const { page, limit } = req.query;

    const lead = await Lead.findOne({ _id: id, isDeleted: false }, '_id assignedTo');
    if (!lead || !isLeadAccessible(req.user, lead)) {
      return next(new AppError(404, 'Lead not found'));
    }

    const filter = { lead: lead._id, isDeleted: false };
    const skip = (page - 1) * limit;

    const [activities, total] = await Promise.all([
      LeadActivity.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .populate('actor', 'name role'),
      LeadActivity.countDocuments(filter),
    ]);

    return sendResponse(res, 200, true, 'Lead timeline fetched successfully', {
      activities: activities.map(sanitizeLeadActivity),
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

async function deleteLeadNote(req, res, next) {
  try {
    const { id, noteId } = req.params;

    const lead = await Lead.findOne({ _id: id, isDeleted: false }, '_id');
    if (!lead) {
      return next(new AppError(404, 'Lead not found'));
    }

    const note = await LeadActivity.findOne({
      _id: noteId,
      lead: lead._id,
      type: ACTIVITY_TYPES.NOTE,
      isDeleted: false,
    });

    if (!note) {
      return next(new AppError(404, 'Note not found'));
    }

    note.isDeleted = true;
    note.deletedAt = new Date();
    note.deletedBy = req.user._id;
    await note.save();

    return sendResponse(res, 200, true, 'Note deleted successfully', null);
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  recordLeadActivity,
  addLeadNote,
  getLeadTimeline,
  deleteLeadNote,
};
