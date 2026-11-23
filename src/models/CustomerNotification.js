
const mongoose = require("mongoose");

const customerNotificationSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
    },
    type: {
      type: String,
      enum: ["booking_cancelled"],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "Customer_Notifications",
  },
);

customerNotificationSchema.index({
  customerId: 1,
  createdAt: -1,
});

customerNotificationSchema.index({
  customerId: 1,
  isRead: 1,
});

module.exports = mongoose.model(
  "CustomerNotification",
  customerNotificationSchema,
);
