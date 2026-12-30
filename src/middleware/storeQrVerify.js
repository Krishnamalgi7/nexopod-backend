const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

// Verify the short-lived Store QR authorization token.
const storeQrVerify = (req, res, next) => {
  try {
    const authorization = req.headers.authorization;

    if (
      typeof authorization !== "string" ||
      !authorization.startsWith("Bearer ")
    ) {
      return res.status(401).json({
        success: false,
        message: "Store QR authorization is required. Please scan the Store QR code.",
      });
    }

    const token = authorization.slice(7).trim();
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    if (
      decoded.purpose !== "storeQrAuthorization" ||
      typeof decoded.storeId !== "string" ||
      !mongoose.Types.ObjectId.isValid(decoded.storeId)
    ) {
      return res.status(401).json({
        success: false,
        message: "Invalid Store QR authorization.",
      });
    }

    const requestedStoreId = req.body?.storeId;

    if (
      typeof requestedStoreId !== "string" ||
      !mongoose.Types.ObjectId.isValid(requestedStoreId) ||
      requestedStoreId !== decoded.storeId
    ) {
      return res.status(403).json({
        success: false,
        message: "Store QR authorization does not match the selected Store.",
      });
    }

    req.storeQrAuthorization = {
      storeId: decoded.storeId,
    };

    return next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Store QR authorization is invalid or expired. Please scan again.",
    });
  }
};

module.exports = storeQrVerify;