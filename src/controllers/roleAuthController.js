const jwt = require("jsonwebtoken");
const Customer = require("../models/Customer");
const Store = require("../models/Store");
const { sendSms } = require("../services/smsService");
const { buildOtpSms } = require("../services/smsTemplates");

const roleAuthOtps = new Map();
const OTP_VALIDITY_MS = 2 * 60 * 1000;

// Send one OTP for both Customer and Shop Owner authentication.
const sendRoleOtp = async (req, res) => {
  try {
    const { phone } = req.body;

    if (typeof phone !== "string" || !/^[0-9]{10}$/.test(phone.trim())) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid 10-digit phone number.",
      });
    }

    if (process.env.NODE_ENV !== "development") {
      return res.status(503).json({
        success: false,
        message: "Development OTP is not available.",
      });
    }

    const developmentOtp = process.env.CUSTOMER_DEV_OTP || "1234";

    if (!/^[0-9]{4}$/.test(developmentOtp)) {
      return res.status(500).json({
        success: false,
        message: "Development OTP configuration is invalid.",
      });
    }

        roleAuthOtps.set(phone.trim(), {
      otp: developmentOtp,
      expiresAt: Date.now() + OTP_VALIDITY_MS,
      attempts: 0,
    });

    // Send Customer / shared-role OTP through the configured SMS service.
    try {
      const message = buildOtpSms({
        otp: developmentOtp,
        validityMinutes: 2,
      });

      const smsResult = await sendSms({
        to: phone.trim(),
        message,
        purpose: "customer_role_otp",
      });

      console.info("[RoleAuth] OTP SMS status:", smsResult.status);
    } catch (smsError) {
      // Keep the generated OTP valid even if SMS delivery fails.
      console.error("[RoleAuth] OTP SMS failed:", smsError.message);
    }

    return res.status(200).json({
      success: true,
      message: "OTP generated successfully. It is valid for 2 minutes.",
      data: {
        expiresIn: 120,
      },
    });
  } catch (error) {
    console.error("[RoleAuth] OTP request failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to generate OTP. Please try again.",
    });
  }
};

// Verify OTP and identify the available roles.
const verifyRoleOtp = async (req, res) => {
  try {
    const { phone, otp } = req.body;

    if (
      typeof phone !== "string" ||
      typeof otp !== "string" ||
      !/^[0-9]{10}$/.test(phone.trim()) ||
      !/^[0-9]{4}$/.test(otp)
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid 10-digit phone number and 4-digit OTP.",
      });
    }

    if (process.env.NODE_ENV !== "development") {
      return res.status(503).json({
        success: false,
        message: "Development OTP login is not available.",
      });
    }

    const customerPhone = phone.trim();
    const otpSession = roleAuthOtps.get(customerPhone);

    if (!otpSession) {
      return res.status(401).json({
        success: false,
        message: "Please request an OTP before continuing.",
      });
    }

    if (Date.now() >= otpSession.expiresAt) {
      roleAuthOtps.delete(customerPhone);

      return res.status(401).json({
        success: false,
        message: "OTP has expired. Please request a new OTP.",
      });
    }

    if (otp !== otpSession.otp) {
      otpSession.attempts += 1;

      if (otpSession.attempts >= 5) {
        roleAuthOtps.delete(customerPhone);

        return res.status(401).json({
          success: false,
          message: "Too many incorrect attempts. Please request a new OTP.",
        });
      }

      return res.status(401).json({
        success: false,
        message: "Invalid OTP.",
      });
    }

    // Check both account models without creating a Customer.
    const [customer, store] = await Promise.all([
      Customer.findOne({ phone: customerPhone }).select("_id phone name"),
      Store.findOne({
        contactNumber: customerPhone,
      }).select("_id name contactNumber isActive"),
    ]);

    let roles = [];

    if (customer) {
      roles.push("customer");
    }

    if (store) {
      roles.push("shopOwner");
    }

    // A new number can register as a Customer.
    if (roles.length === 0) {
      roles.push("customer");
    }

    // Consume the OTP after successful verification.
    roleAuthOtps.delete(customerPhone);

    // Both roles exist: issue a temporary token for role selection.
    if (roles.length === 2) {
      const selectionToken = jwt.sign(
        {
          purpose: "roleSelection",
          phone: customerPhone,
          customerId: customer._id.toString(),
          storeId: store._id.toString(),
        },
        process.env.JWT_SECRET,
        { expiresIn: "5m" },
      );

      return res.status(200).json({
        success: true,
        message: "Choose how you want to continue.",
        data: {
          requiresRoleSelection: true,
          roles,
          selectionToken,
        },
      });
    }

    // A single available role can be authenticated directly.
    const selectedRole = roles[0];

    return await issueRoleSession({
      res,
      phone: customerPhone,
      role: selectedRole,
      customer,
      store,
    });
  } catch (error) {
    console.error("[RoleAuth] OTP verification failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to verify OTP. Please try again.",
    });
  }
};

// Issue the existing role-specific JWT format.
const issueRoleSession = async ({ res, phone, role, customer, store }) => {
  if (role === "customer") {
    // Create a Customer only when Customer access is selected.
    if (!customer) {
      try {
        customer = await Customer.create({ phone });
      } catch (error) {
        if (error.code !== 11000) {
          throw error;
        }

        customer = await Customer.findOne({ phone });
      }
    }

    if (!customer) {
      throw new Error("Unable to create or find Customer account.");
    }

    const token = jwt.sign(
      {
        role: "customer",
        customerId: customer._id.toString(),
        phone: customer.phone,
      },
      process.env.JWT_SECRET,
      { expiresIn: "1d" },
    );

    return res.status(200).json({
      success: true,
      message: "Customer login successful.",
      data: {
        role: "customer",
        token,
        customer: {
          id: customer._id,
          phone: customer.phone,
          name: customer.name,
        },
      },
    });
  }

  if (role === "shopOwner") {
    if (!store) {
      return res.status(403).json({
        success: false,
        message: "Shop Owner access is not authorized.",
      });
    }

    const token = jwt.sign(
      {
        role: "shopOwner",
        storeId: store._id.toString(),
        phone: store.contactNumber,
      },
      process.env.JWT_SECRET,
      { expiresIn: "1d" },
    );

    return res.status(200).json({
      success: true,
      message: "Shop Owner login successful.",
      data: {
        role: "shopOwner",
        token,
        store: {
          id: store._id,
          name: store.name,
          contactNumber: store.contactNumber,
          isActive: store.isActive,
        },
      },
    });
  }

  return res.status(400).json({
    success: false,
    message: "Invalid role selected.",
  });
};

// Select a role after successful OTP verification.
const selectRole = async (req, res) => {
  try {
    const { selectionToken, role } = req.body;

    if (
      typeof selectionToken !== "string" ||
      !["customer", "shopOwner"].includes(role)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid role selection request.",
      });
    }

    const decoded = jwt.verify(selectionToken, process.env.JWT_SECRET);

    if (
      decoded.purpose !== "roleSelection" ||
      typeof decoded.phone !== "string"
    ) {
      return res.status(401).json({
        success: false,
        message: "Invalid role selection session.",
      });
    }

    const [customer, store] = await Promise.all([
      Customer.findOne({
        _id: decoded.customerId,
        phone: decoded.phone,
      }),
      Store.findOne({
        _id: decoded.storeId,
        contactNumber: decoded.phone,
      }),
    ]);

    if (!customer || !store) {
      return res.status(403).json({
        success: false,
        message: "Your available roles have changed. Please login again.",
      });
    }

    return await issueRoleSession({
      res,
      phone: decoded.phone,
      role,
      customer,
      store,
    });
  } catch (error) {
    console.error("[RoleAuth] Role selection failed:", error.message);

    return res.status(401).json({
      success: false,
      message: "Role selection session expired. Please login again.",
    });
  }
};

module.exports = {
  sendRoleOtp,
  verifyRoleOtp,
  selectRole,
};
