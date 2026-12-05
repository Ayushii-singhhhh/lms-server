const mongoose = require('mongoose');

const leadSourceSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Source name is required'],
      trim: true,
      minlength: [2, 'Source name must be at least 2 characters'],
      maxlength: [60, 'Source name cannot exceed 60 characters'],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
      min: [0, 'Sort order must be non-negative'],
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

leadSourceSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

const LeadSource = mongoose.model('LeadSource', leadSourceSchema);

module.exports = LeadSource;
