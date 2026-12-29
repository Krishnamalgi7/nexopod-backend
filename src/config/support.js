
// Main switch for the entire Support feature.
// Set to true to enable Support, false to disable, no frontend work needed to hide.
const SUPPORT_FEATURE_ENABLED = true;

// Automatically delete support requests and their uploaded images after:
// "30_DAYS" | "90_DAYS" | "NEVER"
const SUPPORT_RETENTION_POLICY = "30_DAYS";

const SUPPORT_RETENTION_DAYS = {
  "30_DAYS": 30,
  "90_DAYS": 90,
  NEVER: null,
};

module.exports = {
  SUPPORT_FEATURE_ENABLED,
  SUPPORT_RETENTION_POLICY,
  SUPPORT_RETENTION_DAYS,
};
