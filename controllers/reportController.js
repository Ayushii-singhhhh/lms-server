const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const LeadStage = require('../models/LeadStage');
const LeadSource = require('../models/LeadSource');
const FollowUp = require('../models/FollowUp');
const User = require('../models/User');
const { FOLLOW_UP_STATUSES, ROLES, STAGE_TYPES } = require('../config/constants');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse } = require('../utils/response');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;

function getTodayISTString(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.toISOString().slice(0, 10);
}

function addDaysToDateStr(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function getMondayISTString(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return dt.toISOString().slice(0, 10);
}

function calcConversionRate(won, lost) {
  const denom = won + lost;
  if (denom === 0) return null;
  return Math.round((won / denom) * 1000) / 10;
}

/**
 * Resolve effective IST date range (default last 30 days) and aggregation filters.
 * Sales users are always locked to their own assignedTo scope even if assignedTo is passed.
 */
function resolveReportContext(req) {
  const { createdFrom, createdTo, source, assignedTo } = req.query;

  const todayStr = getTodayISTString();
  const to = createdTo || todayStr;
  const from = createdFrom || addDaysToDateStr(to, -29);

  if (from > to) {
    throw new AppError(400, 'createdFrom cannot be after createdTo');
  }

  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  const rangeDays = Math.round((toUtc - fromUtc) / DAY_MS) + 1;

  if (rangeDays > MAX_RANGE_DAYS) {
    throw new AppError(400, `Date range cannot exceed ${MAX_RANGE_DAYS} days`);
  }

  const fromDate = new Date(`${from}T00:00:00.000+05:30`);
  const toDate = new Date(`${to}T23:59:59.999+05:30`);

  const leadMatch = {
    isDeleted: false,
    createdAt: { $gte: fromDate, $lte: toDate },
  };

  if (source) {
    leadMatch.source = new mongoose.Types.ObjectId(String(source));
  }

  const followUpScope = {
    leadIsDeleted: false,
  };

  if (req.user.role === ROLES.SALES) {
    const selfId = new mongoose.Types.ObjectId(String(req.user._id));
    leadMatch.assignedTo = selfId;
    followUpScope.assignedTo = selfId;
  } else if (assignedTo) {
    const targetId = new mongoose.Types.ObjectId(String(assignedTo));
    leadMatch.assignedTo = targetId;
    followUpScope.assignedTo = targetId;
  }

  return {
    range: { from, to },
    fromDate,
    toDate,
    todayStr,
    leadMatch,
    followUpScope,
  };
}

async function getStageTypeIds() {
  const stages = await LeadStage.find({}, '_id name color type isActive sortOrder').sort({
    sortOrder: 1,
    createdAt: 1,
  });

  const wonIds = [];
  const lostIds = [];
  for (const s of stages) {
    if (s.type === STAGE_TYPES.WON) wonIds.push(s._id);
    else if (s.type === STAGE_TYPES.LOST) lostIds.push(s._id);
  }

  return { stages, wonIds, lostIds };
}

/**
 * GET /api/reports/overview
 * Note: wonLeads/lostLeads/openLeads reflect each lead's CURRENT stage type (not historical transitions).
 * Follow-up overdue and dueToday are current-time ("as of now") snapshots, NOT filtered by createdFrom/createdTo or source.
 * completedInRange counts follow-ups completed within the effective IST date range.
 */
async function getOverviewReport(req, res, next) {
  try {
    const { range, fromDate, toDate, todayStr, leadMatch, followUpScope } =
      resolveReportContext(req);
    const { wonIds, lostIds } = await getStageTypeIds();

    const now = new Date();
    const todayEnd = new Date(`${todayStr}T23:59:59.999+05:30`);

    const [leadAgg, overdueCount, dueTodayCount, completedInRangeCount] = await Promise.all([
      Lead.aggregate([
        { $match: leadMatch },
        {
          $group: {
            _id: null,
            totalLeads: { $sum: 1 },
            wonLeads: { $sum: { $cond: [{ $in: ['$stage', wonIds] }, 1, 0] } },
            lostLeads: { $sum: { $cond: [{ $in: ['$stage', lostIds] }, 1, 0] } },
            unassignedLeads: { $sum: { $cond: [{ $eq: ['$assignedTo', null] }, 1, 0] } },
          },
        },
      ]),
      FollowUp.countDocuments({
        ...followUpScope,
        status: FOLLOW_UP_STATUSES.PENDING,
        dueAt: mongoose.trusted({ $lt: now }),
      }),
      FollowUp.countDocuments({
        ...followUpScope,
        status: FOLLOW_UP_STATUSES.PENDING,
        dueAt: mongoose.trusted({ $gte: now, $lte: todayEnd }),
      }),
      FollowUp.countDocuments({
        ...followUpScope,
        status: FOLLOW_UP_STATUSES.DONE,
        completedAt: mongoose.trusted({ $gte: fromDate, $lte: toDate }),
      }),
    ]);

    const stats = leadAgg[0] || {
      totalLeads: 0,
      wonLeads: 0,
      lostLeads: 0,
      unassignedLeads: 0,
    };
    const openLeads = Math.max(0, stats.totalLeads - stats.wonLeads - stats.lostLeads);

    return sendResponse(res, 200, true, 'Overview report fetched successfully', {
      range,
      totalLeads: stats.totalLeads,
      openLeads,
      wonLeads: stats.wonLeads,
      lostLeads: stats.lostLeads,
      unassignedLeads: stats.unassignedLeads,
      conversionRate: calcConversionRate(stats.wonLeads, stats.lostLeads),
      followUps: {
        overdue: overdueCount,
        dueToday: dueTodayCount,
        completedInRange: completedInRangeCount,
      },
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/reports/by-source
 * Note: won/lost/open reflect each lead's CURRENT stage type.
 * Dangling or null sources are grouped under "Unknown".
 */
async function getBySourceReport(req, res, next) {
  try {
    const { range, leadMatch } = resolveReportContext(req);
    const [{ wonIds, lostIds }, allSources] = await Promise.all([
      getStageTypeIds(),
      LeadSource.find({}, '_id name isActive sortOrder').sort({ sortOrder: 1, createdAt: 1 }),
    ]);

    const agg = await Lead.aggregate([
      { $match: leadMatch },
      {
        $group: {
          _id: '$source',
          total: { $sum: 1 },
          won: { $sum: { $cond: [{ $in: ['$stage', wonIds] }, 1, 0] } },
          lost: { $sum: { $cond: [{ $in: ['$stage', lostIds] }, 1, 0] } },
        },
      },
    ]);

    const sourceMap = new Map(allSources.map((s) => [String(s._id), s]));
    const rows = [];
    let unknownTotal = 0;
    let unknownWon = 0;
    let unknownLost = 0;

    for (const item of agg) {
      const idStr = item._id ? String(item._id) : null;
      const srcDoc = idStr ? sourceMap.get(idStr) : null;
      if (!srcDoc) {
        unknownTotal += item.total;
        unknownWon += item.won;
        unknownLost += item.lost;
      } else {
        const open = Math.max(0, item.total - item.won - item.lost);
        rows.push({
          sourceId: idStr,
          name: srcDoc.name,
          isActive: Boolean(srcDoc.isActive),
          sortOrder: srcDoc.sortOrder,
          total: item.total,
          won: item.won,
          lost: item.lost,
          open,
          conversionRate: calcConversionRate(item.won, item.lost),
        });
      }
    }

    rows.sort((a, b) => a.sortOrder - b.sortOrder);

    if (unknownTotal > 0) {
      const unknownOpen = Math.max(0, unknownTotal - unknownWon - unknownLost);
      rows.push({
        sourceId: null,
        name: 'Unknown',
        isActive: true,
        sortOrder: Number.MAX_SAFE_INTEGER,
        total: unknownTotal,
        won: unknownWon,
        lost: unknownLost,
        open: unknownOpen,
        conversionRate: calcConversionRate(unknownWon, unknownLost),
      });
    }

    return sendResponse(res, 200, true, 'Source report fetched successfully', {
      range,
      sources: rows.map(({ sortOrder: _so, ...rest }) => rest),
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/reports/by-stage
 * Returns active stages in sortOrder, inactive stages with leads, and "Unknown" for dangling stage IDs.
 */
async function getByStageReport(req, res, next) {
  try {
    const { range, leadMatch } = resolveReportContext(req);
    const [{ stages }, agg] = await Promise.all([
      getStageTypeIds(),
      Lead.aggregate([
        { $match: leadMatch },
        {
          $group: {
            _id: '$stage',
            total: { $sum: 1 },
          },
        },
      ]),
    ]);

    const stageMap = new Map(stages.map((s) => [String(s._id), s]));
    const countMap = new Map();
    let unknownTotal = 0;

    for (const item of agg) {
      const idStr = item._id ? String(item._id) : null;
      if (idStr && stageMap.has(idStr)) {
        countMap.set(idStr, item.total);
      } else {
        unknownTotal += item.total;
      }
    }

    const resultStages = stages
      .filter((s) => s.isActive || (countMap.get(String(s._id)) || 0) > 0)
      .map((s) => ({
        stageId: String(s._id),
        name: s.name,
        color: s.color,
        type: s.type,
        isActive: Boolean(s.isActive),
        sortOrder: s.sortOrder,
        total: countMap.get(String(s._id)) || 0,
      }));

    if (unknownTotal > 0) {
      resultStages.push({
        stageId: null,
        name: 'Unknown',
        color: '#94A3B8',
        type: 'open',
        isActive: true,
        sortOrder: Number.MAX_SAFE_INTEGER,
        total: unknownTotal,
      });
    }

    return sendResponse(res, 200, true, 'Stage report fetched successfully', {
      range,
      stages: resultStages,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/reports/by-user (admin, manager only)
 * Note: won/lost/open reflect each lead's CURRENT stage type.
 * overdueFollowUps is a current-time snapshot (not filtered by createdFrom/createdTo or source).
 * Always includes active sales/manager users (even with 0), plus inactive/admin users with leads, plus Unassigned.
 */
async function getByUserReport(req, res, next) {
  try {
    const { range, leadMatch, followUpScope } = resolveReportContext(req);
    const { wonIds, lostIds } = await getStageTypeIds();
    const now = new Date();

    const [leadAgg, overdueAgg, allUsers] = await Promise.all([
      Lead.aggregate([
        { $match: leadMatch },
        {
          $group: {
            _id: '$assignedTo',
            total: { $sum: 1 },
            won: { $sum: { $cond: [{ $in: ['$stage', wonIds] }, 1, 0] } },
            lost: { $sum: { $cond: [{ $in: ['$stage', lostIds] }, 1, 0] } },
          },
        },
      ]),
      FollowUp.aggregate([
        {
          $match: {
            ...followUpScope,
            status: FOLLOW_UP_STATUSES.PENDING,
            dueAt: { $lt: now },
          },
        },
        {
          $group: {
            _id: '$assignedTo',
            overdueFollowUps: { $sum: 1 },
          },
        },
      ]),
      User.find({}, '_id name role isActive').sort({ name: 1 }),
    ]);

    const leadStatsMap = new Map();
    let unassignedStats = { total: 0, won: 0, lost: 0 };

    for (const item of leadAgg) {
      if (item._id === null) {
        unassignedStats = { total: item.total, won: item.won, lost: item.lost };
      } else {
        leadStatsMap.set(String(item._id), {
          total: item.total,
          won: item.won,
          lost: item.lost,
        });
      }
    }

    const overdueMap = new Map();
    let unassignedOverdue = 0;
    for (const item of overdueAgg) {
      if (item._id === null) {
        unassignedOverdue = item.overdueFollowUps;
      } else {
        overdueMap.set(String(item._id), item.overdueFollowUps);
      }
    }

    const users = [];
    for (const u of allUsers) {
      const idStr = String(u._id);
      const stats = leadStatsMap.get(idStr) || { total: 0, won: 0, lost: 0 };
      const isDefaultVisible =
        u.isActive && (u.role === ROLES.SALES || u.role === ROLES.MANAGER);
      const hasLeads = stats.total > 0;

      if (isDefaultVisible || hasLeads) {
        const open = Math.max(0, stats.total - stats.won - stats.lost);
        users.push({
          userId: idStr,
          name: u.name,
          role: u.role,
          isActive: Boolean(u.isActive),
          total: stats.total,
          won: stats.won,
          lost: stats.lost,
          open,
          conversionRate: calcConversionRate(stats.won, stats.lost),
          overdueFollowUps: overdueMap.get(idStr) || 0,
        });
      }
    }

    const unassignedOpen = Math.max(
      0,
      unassignedStats.total - unassignedStats.won - unassignedStats.lost
    );
    users.push({
      userId: null,
      name: 'Unassigned',
      role: null,
      isActive: true,
      total: unassignedStats.total,
      won: unassignedStats.won,
      lost: unassignedStats.lost,
      open: unassignedOpen,
      conversionRate: calcConversionRate(unassignedStats.won, unassignedStats.lost),
      overdueFollowUps: unassignedOverdue,
    });

    return sendResponse(res, 200, true, 'User report fetched successfully', {
      range,
      users,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/reports/trend
 * Daily or Monday-start weekly lead creation trend in Asia/Kolkata, zero-filled without gaps.
 * Note: For weekly granularity, the first and last week buckets may be partial if [from, to]
 * starts mid-week or ends before Sunday.
 */
async function getTrendReport(req, res, next) {
  try {
    const { range, leadMatch } = resolveReportContext(req);
    const { granularity } = req.query;

    const dailyAgg = await Lead.aggregate([
      { $match: leadMatch },
      {
        $group: {
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$createdAt',
              timezone: 'Asia/Kolkata',
            },
          },
          count: { $sum: 1 },
        },
      },
    ]);

    const dayCountMap = new Map(dailyAgg.map((row) => [row._id, row.count]));

    if (granularity === 'week') {
      const weekCountMap = new Map();
      let cursor = range.from;
      while (cursor <= range.to) {
        const weekStart = getMondayISTString(cursor);
        const existing = weekCountMap.get(weekStart) || 0;
        weekCountMap.set(weekStart, existing + (dayCountMap.get(cursor) || 0));
        cursor = addDaysToDateStr(cursor, 1);
      }

      const points = Array.from(weekCountMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([weekStart, count]) => ({ weekStart, count }));

      return sendResponse(res, 200, true, 'Trend report fetched successfully', {
        range,
        granularity,
        points,
      });
    }

    const points = [];
    let cursor = range.from;
    while (cursor <= range.to) {
      points.push({
        date: cursor,
        count: dayCountMap.get(cursor) || 0,
      });
      cursor = addDaysToDateStr(cursor, 1);
    }

    return sendResponse(res, 200, true, 'Trend report fetched successfully', {
      range,
      granularity,
      points,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getOverviewReport,
  getBySourceReport,
  getByStageReport,
  getByUserReport,
  getTrendReport,
};
