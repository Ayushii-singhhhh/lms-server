const mongoose = require('mongoose');
const { CREATED_VIA, CREATED_VIA_LIST } = require('../config/constants');

const leadSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Lead name is required'],
      trim: true,
      minlength: [2, 'Lead name must be at least 2 characters'],
      maxlength: [100, 'Lead name cannot exceed 100 characters'],
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
    },
    phoneNormalized: {
      type: String,
      required: [true, 'Normalized phone is required'],
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: null,
    },
    company: {
      type: String,
      trim: true,
      maxlength: [120, 'Company cannot exceed 120 characters'],
      default: null,
    },
    city: {
      type: String,
      trim: true,
      maxlength: [80, 'City cannot exceed 80 characters'],
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: [1000, 'Notes cannot exceed 1000 characters'],
      default: null,
    },
    source: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LeadSource',
      required: [true, 'Lead source is required'],
    },
    stage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LeadStage',
      required: [true, 'Lead stage is required'],
    },
    stageChangedAt: {
      type: Date,
      default: Date.now,
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    utmSource: { type: String, trim: true, default: null },
    utmMedium: { type: String, trim: true, default: null },
    utmCampaign: { type: String, trim: true, default: null },
    utmContent: { type: String, trim: true, default: null },
    gclid: { type: String, trim: true, default: null },
    fbclid: { type: String, trim: true, default: null },
    referrer: { type: String, trim: true, default: null },
    landingPage: { type: String, trim: true, default: null },
    referredBy: { type: String, trim: true, default: null },
    externalRef: { type: String, trim: true, default: undefined },
    createdVia: {
      type: String,
      enum: {
        values: CREATED_VIA_LIST,
        message: 'Invalid createdVia value',
      },
      default: CREATED_VIA.MANUAL,
    },
    firstTouch: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    lastTouch: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    importBatch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImportBatch',
      default: null,
    },
    importedInitialStage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LeadStage',
      default: null,
    },
    importedInitialAssignee: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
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

leadSchema.index(
  { phoneNormalized: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } }
);
leadSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false, email: { $type: 'string' } } }
);
leadSchema.index({ source: 1 });
leadSchema.index({ stage: 1 });
leadSchema.index({ assignedTo: 1 });
leadSchema.index({ isDeleted: 1 });
leadSchema.index({ createdAt: -1 });
leadSchema.index({ isDeleted: 1, createdAt: -1 });
leadSchema.index({ isDeleted: 1, stage: 1, createdAt: -1 });
leadSchema.index({ isDeleted: 1, stage: 1, stageChangedAt: -1 });
leadSchema.index({ isDeleted: 1, assignedTo: 1, createdAt: -1 });
leadSchema.index({ isDeleted: 1, source: 1, createdAt: -1 });
leadSchema.index({ importBatch: 1 });
leadSchema.index({ externalRef: 1 }, { unique: true, sparse: true });

const Lead = mongoose.model('Lead', leadSchema);

module.exports = Lead;
