
const express = require("express");

const {
  createSupportRequest,
} = require("../controllers/supportController");

const uploadSupportImages = require("../middleware/uploadSupportImages");
const supportFeatureEnabled = require("../middleware/supportFeatureEnabled");
const { supportSubmitLimiter } = require("../middleware/otpRateLimit");
const {
  SUPPORT_FEATURE_ENABLED,
} = require("../config/support");

const router = express.Router();

// Let the frontend check whether Support is enabled.
router.get("/status", (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      enabled: SUPPORT_FEATURE_ENABLED,
    },
  });
});

// Submit a Support request from the public customer website.
router.post(
  "/",
  supportFeatureEnabled,
  supportSubmitLimiter,
  uploadSupportImages,
  createSupportRequest,
);

module.exports = router;
