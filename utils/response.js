/**
 * Send standardized API response.
 * @param {import('express').Response} res
 * @param {number} statusCode
 * @param {boolean} success
 * @param {string} message
 * @param {any} [data=null]
 */
function sendResponse(res, statusCode, success, message, data = null) {
  return res.status(statusCode).json({
    success,
    message,
    data,
  });
}

/**
 * Return a safe user object without passwordHash or internal fields.
 * @param {any} user
 */
function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: String(user._id || user.id),
    name: user.name,
    email: user.email,
    phone: user.phone ?? null,
    role: user.role,
    isActive: Boolean(user.isActive),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function sanitizeLeadSource(source) {
  if (!source) return null;
  return {
    id: String(source._id || source.id),
    name: source.name,
    isActive: Boolean(source.isActive),
    sortOrder: source.sortOrder,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
}

function sanitizeLeadStage(stage) {
  if (!stage) return null;
  return {
    id: String(stage._id || stage.id),
    name: stage.name,
    sortOrder: stage.sortOrder,
    color: stage.color,
    type: stage.type,
    isActive: Boolean(stage.isActive),
    isDefault: Boolean(stage.isDefault),
    createdAt: stage.createdAt,
    updatedAt: stage.updatedAt,
  };
}

function formatPopulatedUser(u) {
  if (!u) return null;
  if (typeof u === 'object' && u.name !== undefined) {
    return {
      id: String(u._id || u.id),
      name: u.name,
      email: u.email,
      role: u.role,
    };
  }
  return String(u);
}

function sanitizeLead(lead) {
  if (!lead) return null;
  const sourceVal =
    lead.source && typeof lead.source === 'object' && lead.source.name !== undefined
      ? { id: String(lead.source._id || lead.source.id), name: lead.source.name }
      : lead.source
      ? String(lead.source)
      : null;

  const stageVal =
    lead.stage && typeof lead.stage === 'object' && lead.stage.name !== undefined
      ? {
          id: String(lead.stage._id || lead.stage.id),
          name: lead.stage.name,
          color: lead.stage.color,
          type: lead.stage.type,
          isDefault: Boolean(lead.stage.isDefault),
        }
      : lead.stage
      ? String(lead.stage)
      : null;

  return {
    id: String(lead._id || lead.id),
    name: lead.name,
    phone: lead.phone,
    phoneNormalized: lead.phoneNormalized,
    email: lead.email ?? null,
    company: lead.company ?? null,
    city: lead.city ?? null,
    notes: lead.notes ?? null,
    source: sourceVal,
    stage: stageVal,
    stageChangedAt: lead.stageChangedAt,
    assignedTo: formatPopulatedUser(lead.assignedTo),
    assignedAt: lead.assignedAt ?? null,
    assignedBy: formatPopulatedUser(lead.assignedBy),
    createdBy: formatPopulatedUser(lead.createdBy),
    utmSource: lead.utmSource ?? null,
    utmMedium: lead.utmMedium ?? null,
    utmCampaign: lead.utmCampaign ?? null,
    utmContent: lead.utmContent ?? null,
    referrer: lead.referrer ?? null,
    landingPage: lead.landingPage ?? null,
    referredBy: lead.referredBy ?? null,
    createdVia: lead.createdVia,
    firstTouch: lead.firstTouch ?? null,
    lastTouch: lead.lastTouch ?? null,
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
  };
}

function sanitizeLeadActivity(activity) {
  if (!activity) return null;
  const actorVal =
    activity.actor && typeof activity.actor === 'object' && activity.actor.name !== undefined
      ? {
          id: String(activity.actor._id || activity.actor.id),
          name: activity.actor.name,
          role: activity.actor.role,
        }
      : activity.actor
      ? String(activity.actor)
      : null;

  return {
    id: String(activity._id || activity.id),
    lead: String(activity.lead),
    actor: actorVal,
    type: activity.type,
    text: activity.text ?? null,
    meta: activity.meta ?? null,
    createdAt: activity.createdAt,
  };
}

function sanitizeFollowUp(followUp) {
  if (!followUp) return null;

  const leadVal =
    followUp.lead && typeof followUp.lead === 'object' && followUp.lead.name !== undefined
      ? {
          id: String(followUp.lead._id || followUp.lead.id),
          name: followUp.lead.name,
          phone: followUp.lead.phone,
          stage:
            followUp.lead.stage &&
            typeof followUp.lead.stage === 'object' &&
            followUp.lead.stage.name !== undefined
              ? {
                  id: String(followUp.lead.stage._id || followUp.lead.stage.id),
                  name: followUp.lead.stage.name,
                  color: followUp.lead.stage.color,
                }
              : followUp.lead.stage
              ? String(followUp.lead.stage)
              : null,
        }
      : followUp.lead
      ? String(followUp.lead)
      : null;

  return {
    id: String(followUp._id || followUp.id),
    lead: leadVal,
    assignedTo: formatPopulatedUser(followUp.assignedTo),
    createdBy: formatPopulatedUser(followUp.createdBy),
    dueAt: followUp.dueAt,
    type: followUp.type,
    note: followUp.note ?? null,
    status: followUp.status,
    completedAt: followUp.completedAt ?? null,
    completedBy: formatPopulatedUser(followUp.completedBy),
    outcome: followUp.outcome ?? null,
    cancelledAt: followUp.cancelledAt ?? null,
    cancelledBy: formatPopulatedUser(followUp.cancelledBy),
    createdAt: followUp.createdAt,
    updatedAt: followUp.updatedAt,
  };
}

function sanitizeBoardLeadCard(lead, followUpInfo = null) {
  if (!lead) return null;

  const sourceVal =
    lead.source && typeof lead.source === 'object' && lead.source.name !== undefined
      ? { id: String(lead.source._id || lead.source.id), name: lead.source.name }
      : lead.source
      ? { id: String(lead.source), name: null }
      : null;

  const assignedToVal =
    lead.assignedTo && typeof lead.assignedTo === 'object' && lead.assignedTo.name !== undefined
      ? { id: String(lead.assignedTo._id || lead.assignedTo.id), name: lead.assignedTo.name }
      : null;

  const nextFollowUpAt = followUpInfo?.nextFollowUpAt || null;
  const hasOverdueFollowUp = Boolean(
    nextFollowUpAt && new Date(nextFollowUpAt).getTime() < Date.now()
  );

  return {
    id: String(lead._id || lead.id),
    name: lead.name,
    phone: lead.phone,
    company: lead.company ?? null,
    city: lead.city ?? null,
    source: sourceVal,
    assignedTo: assignedToVal,
    stageChangedAt: lead.stageChangedAt,
    createdAt: lead.createdAt,
    nextFollowUpAt,
    hasOverdueFollowUp,
  };
}

function sanitizeImportBatch(batch) {
  if (!batch) return null;
  return {
    id: String(batch._id || batch.id),
    uploadedBy:
      batch.uploadedBy && typeof batch.uploadedBy === 'object' && batch.uploadedBy.name !== undefined
        ? { id: String(batch.uploadedBy._id || batch.uploadedBy.id), name: batch.uploadedBy.name }
        : batch.uploadedBy
        ? String(batch.uploadedBy)
        : null,
    counts: batch.counts,
    status: batch.status,
    undoneAt: batch.undoneAt ?? null,
    undoneBy:
      batch.undoneBy && typeof batch.undoneBy === 'object' && batch.undoneBy.name !== undefined
        ? { id: String(batch.undoneBy._id || batch.undoneBy.id), name: batch.undoneBy.name }
        : batch.undoneBy
        ? String(batch.undoneBy)
        : null,
    createdAt: batch.createdAt,
  };
}

module.exports = {
  sendResponse,
  sanitizeUser,
  sanitizeLeadSource,
  sanitizeLeadStage,
  sanitizeLead,
  sanitizeLeadActivity,
  sanitizeFollowUp,
  sanitizeBoardLeadCard,
  sanitizeImportBatch,
};
