
const mongoose = require("mongoose");

const supportImageSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["upload"],
      default: "upload",
      required: true,
    },
    path: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { _id: false },
);

const supportRequestSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },

    phone: {
      type: String,
      required: true,
      match: /^[0-9]{10}$/,
    },

    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },

    description: {
      type: String,
      required: true,
      trim: true,
      minlength: 10,
      maxlength: 3000,
    },

    images: {
      type: [supportImageSchema],
      default: [],
      validate: {
        validator: (images) => images.length <= 3,
        message: "A maximum of 3 images is allowed.",
      },
    },
  },
  {
    timestamps: true,
    collection: "Support_Requests",
  },
);

// Supports newest-first listing and date-based filtering.
supportRequestSchema.index({ createdAt: -1 });

module.exports = mongoose.model(
  "SupportRequest",
  supportRequestSchema,
);
