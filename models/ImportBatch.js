const mongoose = require('mongoose');

const importBatchSchema = new mongoose.Schema(
  {
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'UploadedBy user is required'],
    },
    counts: {
      total: { type: Number, required: true, default: 0 },
      imported: { type: Number, required: true, default: 0 },
      duplicate: { type: Number, required: true, default: 0 },
      invalid: { type: Number, required: true, default: 0 },
    },
    status: {
      type: String,
      enum: ['completed', 'undone'],
      default: 'completed',
    },
    undoneAt: {
      type: Date,
      default: null,
    },
    undoneBy: {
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

importBatchSchema.index({ createdAt: -1 });

const ImportBatch = mongoose.model('ImportBatch', importBatchSchema);

module.exports = ImportBatch;
