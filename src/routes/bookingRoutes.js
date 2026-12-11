const express = require("express");

const {
  createPhoneChargingBooking,
  createPickMeLaterBooking,
  verifyPickMeLaterPicker,
  verifyPickMeLaterPickerByStore,
  verifyPickMeLaterCustomer,
  getPickMeLaterCollectionSummary,
  collectPickMeLaterItems,
} = require("../controllers/bookingController");

const { verifyOtpLimiter } = require("../middleware/otpRateLimit");
const pickerSessionVerify = require("../middleware/pickerSessionVerify");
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

// Verify the nominated picker using their direct link and PIN.
router.post(
  "/pick-me-later/verify/:token",
  verifyOtpLimiter,
  verifyPickMeLaterPicker,
);

// Verify the customer for self-collection using their booking reference and PIN.
router.post(
  "/pick-me-later/customer/verify",
  verifyOtpLimiter,
  verifyPickMeLaterCustomer,
);

// Verify the nominated picker using Store QR, mobile number, and PIN.
router.post(
  "/pick-me-later/verify-by-store",
  verifyOtpLimiter,
  verifyPickMeLaterPickerByStore,
);

// Get the current selection's pricing summary.
router.post(
  "/pick-me-later/:bookingId/summary",
  pickerSessionVerify,
  getPickMeLaterCollectionSummary,
);

// Collect selected Pick Me Later item types using the picker's session.
router.post(
  "/pick-me-later/:bookingId/collect",
  pickerSessionVerify,
  collectPickMeLaterItems,
);

module.exports = router;
