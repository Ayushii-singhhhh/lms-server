const mongoose = require('mongoose');
const {
  FOLLOW_UP_TYPES,
  FOLLOW_UP_TYPE_LIST,
  FOLLOW_UP_STATUSES,
  FOLLOW_UP_STATUS_LIST,
} = require('../config/constants');

const followUpSchema = new mongoose.Schema(
  {
    lead: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Lead',
      required: [true, 'Lead reference is required'],
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'CreatedBy user is required'],
    },
    dueAt: {
      type: Date,
      required: [true, 'dueAt is required'],
    },
    type: {
      type: String,
      enum: {
        values: FOLLOW_UP_TYPE_LIST,
        message: 'Invalid follow-up type',
      },
      default: FOLLOW_UP_TYPES.CALL,
    },
    note: {
      type: String,
      trim: true,
      maxlength: [500, 'Note cannot exceed 500 characters'],
      default: null,
    },
    status: {
      type: String,
      enum: {
        values: FOLLOW_UP_STATUS_LIST,
        message: 'Invalid follow-up status',
      },
      default: FOLLOW_UP_STATUSES.PENDING,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    completedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    outcome: {
      type: String,
      trim: true,
      maxlength: [500, 'Outcome cannot exceed 500 characters'],
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    leadIsDeleted: {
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

followUpSchema.index(
  { assignedTo: 1, status: 1, dueAt: 1 },
  { partialFilterExpression: { leadIsDeleted: false } }
);
followUpSchema.index(
  { status: 1, dueAt: 1 },
  { partialFilterExpression: { leadIsDeleted: false } }
);
followUpSchema.index(
  { lead: 1, status: 1, dueAt: 1 },
  { partialFilterExpression: { leadIsDeleted: false } }
);

const FollowUp = mongoose.model('FollowUp', followUpSchema);

module.exports = FollowUp;
