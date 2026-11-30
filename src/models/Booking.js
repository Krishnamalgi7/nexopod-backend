const mongoose = require("mongoose");

const bookingSchema = new mongoose.Schema(
  {
    // Link the booking to the selected Store.
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
    },

    bookingReference: {
      type: String,
      trim: true,
      uppercase: true,
    },

    // Link the booking to the Customer.
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      default: null,
    },

    customerName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },

    customerPhone: {
      type: String,
      required: true,
      trim: true,
      match: /^[0-9]{10}$/,
    },

    // Store only the hashed booking PIN, never the plain PIN.
    pinHash: {
      type: String,
      default: null,
      select: false,
    },

    pinEncrypted: {
      type: String,
      default: null,
      select: false,
    },

    pinExpiresAt: {
      type: Date,
      default: null,
    },

    pinAttempts: {
      type: Number,
      default: 0,
    },

    pinUsedAt: {
      type: Date,
      default: null,
    },

    // Store the selected service.
    service: {
      type: String,
      enum: ["Phone Charging", "Pick Me Later"],
      required: true,
    },

    // Store the exact customer-selected start date and time.
    startAt: {
      type: Date,
      required: true,
    },

    // Physical charging slot selected by the customer.
    slotNumber: {
      type: Number,
      min: 1,
      max: 100,
      required: function () {
        return this.service === "Phone Charging";
      },
    },

    // Customer-selected charging duration.
    durationMinutes: {
      type: Number,
      enum: [15, 30, 45, 60],
      required: function () {
        return this.service === "Phone Charging";
      },
    },

    // Calculated end time of the Phone Charging session.
    serviceEndAt: {
      type: Date,
      default: null,
    },

    // Store the collection deadline for Pick Me Later bookings.
    endAt: {
      type: Date,
      default: null,
    },

    // Pick Me Later item details.
    itemName: {
      type: String,
      trim: true,
      minlength: 2,
      maxlength: 100,
      default: null,
    },

    itemQuantity: {
      type: Number,
      min: 1,
      default: null,
    },

    // Multiple items stored under one Pick Me Later booking.
    items: [
      {
        name: {
          type: String,
          required: true,
          trim: true,
          minlength: 2,
          maxlength: 100,
        },
        quantity: {
          type: Number,
          required: true,
          min: 1,
          max: 100,
        },
      },
    ],

    // Common photos uploaded for the entire Pick Me Later booking.
    itemPhotos: [
      {
        path: {
          type: String,
          required: true,
        },
        filename: {
          type: String,
          required: true,
        },
      },
    ],

    // Whether another person is assigned to collect the item.
    assignPicker: {
      type: Boolean,
      default: false,
    },

    pickerName: {
      type: String,
      trim: true,
      minlength: 2,
      maxlength: 100,
      default: null,
    },

    pickerPhone: {
      type: String,
      trim: true,
      match: /^[0-9]{10}$/,
      default: null,
    },

    pickerVerifiedAt: {
      type: Date,
      default: null,
    },

    // Secure token used to identify the booking from the pickup link.
    pickerTokenHash: {
      type: String,
      default: null,
      select: false,
    },

    pickerTokenEncrypted: {
      type: String,
      default: null,
      select: false,
    },

    pickerTokenEncrypted: {
      type: String,
      default: null,
      select: false,
    },

    pickerTokenExpiresAt: {
      type: Date,
      default: null,
    },

    pickerTokenUsedAt: {
      type: Date,
      default: null,
    },

    // Track the booking and charging session status.
    status: {
      type: String,
      enum: ["confirmed", "completed", "cancelled"],
      default: "confirmed",
    },
  },
  {
    timestamps: true,
    collection: "Bookings",
  },
);

// Support Phone Charging slot availability and time-overlap checks.
bookingSchema.index({
  storeId: 1,
  service: 1,
  slotNumber: 1,
  status: 1,
  startAt: 1,
  serviceEndAt: 1,
});

// Ensure every generated Booking Reference is unique.
bookingSchema.index({ bookingReference: 1 }, { unique: true, sparse: true });

// Index Customer booking history.
bookingSchema.index({
  customerId: 1,
  createdAt: -1,
});

// Index Store booking management.
bookingSchema.index({
  storeId: 1,
  createdAt: -1,
  _id: 1,
});

// Index bookings by their PIN expiry for verification.
bookingSchema.index({
  pinExpiresAt: 1,
});

// Create the Booking model.
const Booking = mongoose.model("Booking", bookingSchema);

module.exports = Booking;
