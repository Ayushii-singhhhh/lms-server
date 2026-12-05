const mongoose = require('mongoose');
const { STAGE_TYPES, STAGE_TYPE_LIST } = require('../config/constants');

const leadStageSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Stage name is required'],
      trim: true,
      minlength: [2, 'Stage name must be at least 2 characters'],
      maxlength: [60, 'Stage name cannot exceed 60 characters'],
    },
    sortOrder: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Sort order must be non-negative'],
    },
    color: {
      type: String,
      trim: true,
      default: '#6366F1',
      match: [/^#[0-9A-Fa-f]{6}$/, 'Color must be a valid 6-digit hex code'],
    },
    type: {
      type: String,
      required: [true, 'Stage type is required'],
      enum: {
        values: STAGE_TYPE_LIST,
        message: 'Stage type must be one of: open, won, lost',
      },
      default: STAGE_TYPES.OPEN,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

leadStageSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
leadStageSchema.index(
  { isDefault: 1 },
  { unique: true, partialFilterExpression: { isDefault: true } }
);

const LeadStage = mongoose.model('LeadStage', leadStageSchema);

module.exports = LeadStage;
