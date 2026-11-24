
const express = require("express");

const {
  sendRoleOtp,
  verifyRoleOtp,
  selectRole,
} = require("../controllers/roleAuthController");

const {
  sendOtpLimiter,
  verifyOtpLimiter,
} = require("../middleware/otpRateLimit");

const router = express.Router();

router.post("/send-otp", sendOtpLimiter, sendRoleOtp);

router.post("/verify-otp", verifyOtpLimiter, verifyRoleOtp);

router.post("/select-role", selectRole);

module.exports = router;
