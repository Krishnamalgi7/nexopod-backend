
const {
  SUPPORT_FEATURE_ENABLED,
} = require("../config/support");

const supportFeatureEnabled = (req, res, next) => {
  if (!SUPPORT_FEATURE_ENABLED) {
    return res.status(503).json({
      success: false,
      message: "Support feature is currently unavailable.",
    });
  }

  next();
};

module.exports = supportFeatureEnabled;
