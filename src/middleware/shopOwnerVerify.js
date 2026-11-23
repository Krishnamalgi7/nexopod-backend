
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Store = require("../models/Store");

const createShopOwnerVerify = (allowInactive = false) => {
  return async (req, res, next) => {
    try {
      const authHeader = req.headers.authorization;

      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
          success: false,
          message: "Shop Owner authentication required.",
        });
      }

      const token = authHeader.split(" ")[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      if (
        decoded.role !== "shopOwner" ||
        !mongoose.Types.ObjectId.isValid(decoded.storeId)
      ) {
        return res.status(401).json({
          success: false,
          message: "Invalid Shop Owner token.",
        });
      }

      const storeQuery = {
        _id: decoded.storeId,
      };

      if (!allowInactive) {
        storeQuery.isActive = true;
      }

      const store = await Store.findOne(storeQuery).select(
        "_id name contactNumber isActive",
      );

      if (!store) {
        return res.status(403).json({
          success: false,
          message:
            "Store is inactive or Shop Owner access is no longer authorized.",
        });
      }

      req.store = store;
      next();
    } catch (error) {
      console.error("Shop Owner authentication error:", error.message);

      return res.status(401).json({
        success: false,
        message: "Invalid or expired Shop Owner session.",
      });
    }
  };
};

const shopOwnerVerify = createShopOwnerVerify();

shopOwnerVerify.allowInactive = createShopOwnerVerify(true);

module.exports = shopOwnerVerify;
