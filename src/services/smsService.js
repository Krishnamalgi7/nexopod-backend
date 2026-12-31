
const maskPhoneNumber = (phone) => {
  if (typeof phone !== "string" || phone.length < 4) {
    return "****";
  }

  return `${"*".repeat(phone.length - 4)}${phone.slice(-4)}`;
};

const sendSms = async ({ to, message, purpose = "general" } = {}) => {
  if (!to || !/^[0-9]{10}$/.test(to)) {
    throw new Error("A valid 10-digit mobile number is required.");
  }

  if (typeof message !== "string" || !message.trim()) {
    throw new Error("SMS message cannot be empty.");
  }

  const mode = (process.env.SMS_MODE || "disabled").toLowerCase();

  if (mode === "disabled") {
    return {
      success: false,
      status: "skipped",
      reason: "SMS service is disabled.",
    };
  }

  if (mode === "mock") {
    console.info("[SMS] Mock message prepared:", {
      purpose,
      recipient: maskPhoneNumber(to),
    });

    return {
      success: true,
      status: "simulated",
      recipient: maskPhoneNumber(to),
    };
  }

  if (mode === "provider") {
    throw new Error(
      "SMS provider integration has not been configured yet.",
    );
  }

  throw new Error("Invalid SMS_MODE configuration.");
};

module.exports = {
  sendSms,
};
