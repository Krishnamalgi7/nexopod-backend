
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const { hashPickerToken } = require("../utils/pickMeLaterPinUtils");

// Authenticate either a picker or the customer using their collection session.
const pickerSessionVerify = async (req, res, next) => {
  try {
    const { bookingId } = req.params;
    const authorization = req.headers.authorization;

    if (
      !mongoose.Types.ObjectId.isValid(bookingId) ||
      typeof authorization !== "string" ||
      !authorization.startsWith("Bearer ")
    ) {
      return res.status(401).json({
        success: false,
        message: "Collection authentication is required.",
      });
    }

    const sessionToken = authorization.slice(7).trim();

    if (!/^[a-fA-F0-9]{64}$/.test(sessionToken)) {
      return res.status(401).json({
        success: false,
        message: "Invalid collection session.",
      });
    }

    const now = new Date();
    const sessionTokenHash = hashPickerToken(sessionToken);

    const booking = await Booking.findOne({
      _id: bookingId,
      service: "Pick Me Later",
      status: { $in: ["confirmed", "completed"] },
      $or: [
        {
          pickers: {
            $elemMatch: {
              sessionTokenHash,
              sessionTokenExpiresAt: { $gt: now },
              verifiedAt: { $ne: null },
            },
          },
        },
        {
          customerSessionTokenHash: sessionTokenHash,
          customerSessionTokenExpiresAt: { $gt: now },
          customerVerifiedAt: { $ne: null },
        },
      ],
    }).select("+pickers.sessionTokenHash +customerSessionTokenHash");

    if (!booking) {
      return res.status(401).json({
        success: false,
        message: "Collection session is invalid or expired.",
      });
    }

    const picker = booking.pickers.find(
      (entry) =>
        entry.sessionTokenHash === sessionTokenHash &&
        entry.sessionTokenExpiresAt &&
        entry.sessionTokenExpiresAt > now &&
        entry.verifiedAt,
    );

    if (picker) {
      req.collectorType = "picker";
      req.picker = picker;
    } else if (
      booking.customerSessionTokenHash === sessionTokenHash &&
      booking.customerSessionTokenExpiresAt > now &&
      booking.customerVerifiedAt
    ) {
      req.collectorType = "customer";
      req.customerPhone = booking.customerPhone;
    } else {
      return res.status(401).json({
        success: false,
        message: "Collection session is invalid or expired.",
      });
    }

    req.pickerBooking = booking;

    next();
  } catch (error) {
    console.error(
      "[Pick Me Later] Collection session authentication failed:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to authenticate collection session.",
    });
  }
};

module.exports = pickerSessionVerify;
