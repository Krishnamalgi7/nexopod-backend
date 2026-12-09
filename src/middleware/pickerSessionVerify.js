
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const { hashPickerToken } = require("../utils/pickMeLaterPinUtils");

// Authenticate a picker using their independently issued session token.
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
        message: "Picker authentication is required.",
      });
    }

    const sessionToken = authorization.slice(7).trim();

    if (!/^[a-fA-F0-9]{64}$/.test(sessionToken)) {
      return res.status(401).json({
        success: false,
        message: "Invalid picker session.",
      });
    }

    const now = new Date();
    const sessionTokenHash = hashPickerToken(sessionToken);

        const booking = await Booking.findOne({
      _id: bookingId,
      service: "Pick Me Later",
      status: "confirmed",
      pickers: {
        $elemMatch: {
          sessionTokenHash,
          sessionTokenExpiresAt: { $gt: now },
          verifiedAt: { $ne: null },
        },
      },
    }).select("+pickers.sessionTokenHash");

    if (!booking) {
      return res.status(401).json({
        success: false,
        message: "Picker session is invalid or expired.",
      });
    }

    const picker = booking.pickers.find(
      (entry) =>
        entry.sessionTokenHash === sessionTokenHash &&
        entry.sessionTokenExpiresAt &&
        entry.sessionTokenExpiresAt > now &&
        entry.verifiedAt,
    );

    if (!picker) {
      return res.status(401).json({
        success: false,
        message: "Picker session is invalid or expired.",
      });
    }

    req.pickerBooking = booking;
    req.picker = picker;

    next();
  } catch (error) {
    console.error(
      "[Pick Me Later] Picker session authentication failed:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to authenticate picker session.",
    });
  }
};

module.exports = pickerSessionVerify;
