const LeadSource = require('../models/LeadSource');
const { AppError } = require('../middleware/errorHandler');
const { sendResponse, sanitizeLeadSource } = require('../utils/response');

const NAME_COLLATION = { locale: 'en', strength: 2 };

async function listLeadSources(req, res, next) {
  try {
    const { isActive } = req.query;

    const filter = {};
    if (typeof isActive === 'boolean') {
      filter.isActive = isActive;
    }

    const sources = await LeadSource.find(filter).sort({ sortOrder: 1, createdAt: 1 });

    return sendResponse(res, 200, true, 'Lead sources fetched successfully', {
      sources: sources.map(sanitizeLeadSource),
    });
  } catch (error) {
    return next(error);
  }
}

async function createLeadSource(req, res, next) {
  try {
    const { name, sortOrder, isActive } = req.body;

    const existing = await LeadSource.findOne({ name }).collation(NAME_COLLATION);
    if (existing) {
      return next(new AppError(409, 'A lead source with this name already exists'));
    }

    let resolvedSortOrder = sortOrder;
    if (resolvedSortOrder === undefined) {
      const maxDoc = await LeadSource.findOne().sort({ sortOrder: -1 }).select('sortOrder');
      resolvedSortOrder = maxDoc ? maxDoc.sortOrder + 1 : 0;
    }

    const source = await LeadSource.create({
      name,
      sortOrder: resolvedSortOrder,
      isActive: isActive !== undefined ? isActive : true,
    });

    return sendResponse(res, 201, true, 'Lead source created successfully', {
      source: sanitizeLeadSource(source),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateLeadSource(req, res, next) {
  try {
    const { id } = req.params;
    const { name, sortOrder } = req.body;

    const source = await LeadSource.findById(id);
    if (!source) {
      return next(new AppError(404, 'Lead source not found'));
    }

    if (name !== undefined) {
      const duplicate = await LeadSource.findOne({ name }).collation(NAME_COLLATION);

      if (duplicate && String(duplicate._id) !== String(source._id)) {
        return next(new AppError(409, 'A lead source with this name already exists'));
      }
      source.name = name;
    }

    if (sortOrder !== undefined) {
      source.sortOrder = sortOrder;
    }

    await source.save();

    return sendResponse(res, 200, true, 'Lead source updated successfully', {
      source: sanitizeLeadSource(source),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateLeadSourceStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    const source = await LeadSource.findById(id);
    if (!source) {
      return next(new AppError(404, 'Lead source not found'));
    }

    source.isActive = isActive;
    await source.save();

    return sendResponse(
      res,
      200,
      true,
      `Lead source ${isActive ? 'activated' : 'deactivated'} successfully`,
      { source: sanitizeLeadSource(source) }
    );
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listLeadSources,
  createLeadSource,
  updateLeadSource,
  updateLeadSourceStatus,
};
