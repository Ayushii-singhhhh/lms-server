const LeadStage = require('../models/LeadStage');
const { STAGE_TYPES } = require('../config/constants');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeLeadStage } = require('../utils/response');

const NAME_COLLATION = { locale: 'en', strength: 2 };

async function listLeadStages(req, res, next) {
  try {
    const { isActive, type } = req.query;

    const filter = {};
    if (typeof isActive === 'boolean') {
      filter.isActive = isActive;
    }
    if (type) {
      filter.type = type;
    }

    const stages = await LeadStage.find(filter).sort({ sortOrder: 1, createdAt: 1 });

    return sendResponse(res, 200, true, 'Lead stages fetched successfully', {
      stages: stages.map(sanitizeLeadStage),
    });
  } catch (error) {
    return next(error);
  }
}

async function createLeadStage(req, res, next) {
  try {
    const { name, sortOrder, color, type, isActive, isDefault } = req.body;

    const existing = await LeadStage.findOne({ name }).collation(NAME_COLLATION);
    if (existing) {
      return next(new AppError(409, 'A lead stage with this name already exists'));
    }

    const resolvedType = type || STAGE_TYPES.OPEN;
    const resolvedIsActive = isActive !== undefined ? isActive : true;
    const resolvedIsDefault = isDefault !== undefined ? isDefault : false;

    if (resolvedIsDefault) {
      if (resolvedType !== STAGE_TYPES.OPEN) {
        return next(new AppError(400, "Default stage must have type 'open'"));
      }
      if (!resolvedIsActive) {
        return next(new AppError(400, 'Default stage must be active'));
      }
      await LeadStage.updateMany({ isDefault: true }, { $set: { isDefault: false } });
    }

    let resolvedSortOrder = sortOrder;
    if (resolvedSortOrder === undefined) {
      const maxDoc = await LeadStage.findOne().sort({ sortOrder: -1 }).select('sortOrder');
      resolvedSortOrder = maxDoc ? maxDoc.sortOrder + 1 : 0;
    }

    const stage = await LeadStage.create({
      name,
      sortOrder: resolvedSortOrder,
      color: color || '#6366F1',
      type: resolvedType,
      isActive: resolvedIsActive,
      isDefault: resolvedIsDefault,
    });

    return sendResponse(res, 201, true, 'Lead stage created successfully', {
      stage: sanitizeLeadStage(stage),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateLeadStage(req, res, next) {
  try {
    const { id } = req.params;
    const { name, sortOrder, color, type, isDefault } = req.body;

    const stage = await LeadStage.findById(id);
    if (!stage) {
      return next(new AppError(404, 'Lead stage not found'));
    }

    if (name !== undefined) {
      const duplicate = await LeadStage.findOne({ name }).collation(NAME_COLLATION);

      if (duplicate && String(duplicate._id) !== String(stage._id)) {
        return next(new AppError(409, 'A lead stage with this name already exists'));
      }
    }

    const nextType = type !== undefined ? type : stage.type;
    const nextIsDefault = isDefault !== undefined ? isDefault : stage.isDefault;

    if (stage.isDefault && isDefault === false) {
      return next(
        new AppError(
          400,
          'Cannot unset default stage directly. Set another open stage as default instead.'
        )
      );
    }

    if (nextIsDefault && nextType !== STAGE_TYPES.OPEN) {
      return next(new AppError(400, "Default stage must have type 'open'"));
    }

    if (nextIsDefault && !stage.isActive) {
      return next(new AppError(400, 'Inactive stage cannot be set as default'));
    }

    if (
      stage.isActive &&
      (stage.type === STAGE_TYPES.WON || stage.type === STAGE_TYPES.LOST) &&
      nextType !== stage.type
    ) {
      const activeOfType = await LeadStage.find({ type: stage.type, isActive: true }, '_id');
      const otherActiveOfType = activeOfType.filter(
        (s) => String(s._id) !== String(stage._id)
      ).length;
      if (otherActiveOfType === 0) {
        return next(new AppError(400, `Cannot change type of the last active ${stage.type} stage`));
      }
    }

    if (!stage.isDefault && nextIsDefault === true) {
      await LeadStage.updateMany({ isDefault: true }, { $set: { isDefault: false } });
      stage.isDefault = true;
    }

    if (name !== undefined) stage.name = name;
    if (sortOrder !== undefined) stage.sortOrder = sortOrder;
    if (color !== undefined) stage.color = color;
    if (type !== undefined) stage.type = type;

    await stage.save();

    return sendResponse(res, 200, true, 'Lead stage updated successfully', {
      stage: sanitizeLeadStage(stage),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateLeadStageStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    const stage = await LeadStage.findById(id);
    if (!stage) {
      return next(new AppError(404, 'Lead stage not found'));
    }

    if (isActive === false) {
      if (stage.isDefault) {
        return next(new AppError(400, 'Default stage cannot be deactivated'));
      }

      if (stage.isActive && (stage.type === STAGE_TYPES.WON || stage.type === STAGE_TYPES.LOST)) {
        const activeOfType = await LeadStage.find({ type: stage.type, isActive: true }, '_id');
        const otherActiveOfType = activeOfType.filter(
          (s) => String(s._id) !== String(stage._id)
        ).length;
        if (otherActiveOfType === 0) {
          return next(new AppError(400, `Cannot deactivate the last active ${stage.type} stage`));
        }
      }
    }

    stage.isActive = isActive;
    await stage.save();

    return sendResponse(
      res,
      200,
      true,
      `Lead stage ${isActive ? 'activated' : 'deactivated'} successfully`,
      { stage: sanitizeLeadStage(stage) }
    );
  } catch (error) {
    return next(error);
  }
}

async function reorderLeadStages(req, res, next) {
  try {
    const { orderedIds } = req.body;

    if (new Set(orderedIds).size !== orderedIds.length) {
      return next(new AppError(400, 'orderedIds must not contain duplicate stage IDs'));
    }

    const allStages = await LeadStage.find({}, '_id');
    const existingIds = new Set(allStages.map((s) => String(s._id)));

    if (orderedIds.length !== existingIds.size || orderedIds.some((id) => !existingIds.has(id))) {
      return next(new AppError(400, 'orderedIds must include all stages exactly once'));
    }

    await LeadStage.bulkWrite(
      orderedIds.map((id, index) => ({
        updateOne: {
          filter: { _id: id },
          update: { $set: { sortOrder: index } },
        },
      }))
    );

    const stages = await LeadStage.find({}).sort({ sortOrder: 1, createdAt: 1 });

    return sendResponse(res, 200, true, 'Lead stages reordered successfully', {
      stages: stages.map(sanitizeLeadStage),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listLeadStages,
  createLeadStage,
  updateLeadStage,
  updateLeadStageStatus,
  reorderLeadStages,
};
