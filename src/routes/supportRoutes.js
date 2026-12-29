
const express = require("express");

const {
  getSupportRequests,
  getSupportRequestById,
} = require("../controllers/supportController");

const superAdminVerify = require("../middleware/authMiddleware");
const supportFeatureEnabled = require("../middleware/supportFeatureEnabled");

const router = express.Router();

// Get cursor-paginated Support requests (Super Admin only).
router.get(
  "/",
  supportFeatureEnabled,
  superAdminVerify,
  getSupportRequests,
);

// Get one Support request (Super Admin only).
router.get(
  "/:requestId",
  supportFeatureEnabled,
  superAdminVerify,
  getSupportRequestById,
);

module.exports = router;
