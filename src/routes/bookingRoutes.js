const express = require("express");

const {
  createPhoneChargingBooking,
  createPickMeLaterBooking,
  verifyPickMeLaterPicker,
  resolvePickMeLaterPickup,
  verifyPickMeLaterPickerByStore,
  verifyPickMeLaterCustomer,
  getPickMeLaterCollectionSummary,
  collectPickMeLaterItems,
} = require("../controllers/bookingController");

const { verifyOtpLimiter } = require("../middleware/otpRateLimit");
const pickerSessionVerify = require("../middleware/pickerSessionVerify");
const storeQrVerify = require("../middleware/storeQrVerify");
const uploadPickMeLaterImages = require("../middleware/uploadPickMeLaterImages");
const router = express.Router();

// Create a Phone Charging booking after Store QR authorization.
router.post(
  "/phone-charging",
  storeQrVerify,
  createPhoneChargingBooking,
);

// Create a Pick Me Later booking after Store QR authorization.
router.post(
  "/pick-me-later",
  uploadPickMeLaterImages,
  storeQrVerify,
  createPickMeLaterBooking,
);

// Resolve the Store associated with a Pick Me Later pickup link.
router.post(
  "/pick-me-later/resolve",
  resolvePickMeLaterPickup,
);

// Verify the nominated picker using their direct link, Store QR, and PIN.
router.post(
  "/pick-me-later/verify/:token",
  storeQrVerify,
  verifyOtpLimiter,
  verifyPickMeLaterPicker,
);

// Verify the customer for self-collection using Store QR and PIN.
router.post(
  "/pick-me-later/customer/verify",
  storeQrVerify,
  verifyOtpLimiter,
  verifyPickMeLaterCustomer,
);

// Verify the nominated picker after Store QR authorization.
router.post(
  "/pick-me-later/verify-by-store",
  storeQrVerify,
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
