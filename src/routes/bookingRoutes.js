const express = require("express");

const {
  createPhoneChargingBooking,
  createPickMeLaterBooking,
  verifyPickMeLaterPicker,
} = require("../controllers/bookingController");

const { verifyOtpLimiter } = require("../middleware/otpRateLimit");
const uploadPickMeLaterImages = require("../middleware/uploadPickMeLaterImages");
const router = express.Router();

// Create a Phone Charging booking.
router.post("/phone-charging", createPhoneChargingBooking);

// Create a Pick Me Later storage booking with item photos.
router.post(
  "/pick-me-later",
  uploadPickMeLaterImages,
  createPickMeLaterBooking,
);

// Verify the nominated picker using their link and PIN.
router.post(
  "/pick-me-later/verify/:token",
  verifyOtpLimiter,
  verifyPickMeLaterPicker,
);

module.exports = router;
