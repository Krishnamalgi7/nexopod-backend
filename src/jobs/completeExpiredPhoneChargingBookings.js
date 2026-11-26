const Booking = require("../models/Booking");

let isRunning = false;

const completeExpiredPhoneChargingBookings = async () => {
  if (isRunning) return;

  isRunning = true;

  try {
    const now = new Date();

    const result = await Booking.updateMany(
      {
        service: "Phone Charging",
        status: "confirmed",
        serviceEndAt: {
          $ne: null,
          $lte: now,
        },
      },
      {
        $set: {
          status: "completed",
        },
      },
    );

    if (result.modifiedCount > 0) {
      console.log(
        `[Phone Charging] Automatically completed ${result.modifiedCount} expired session(s).`,
      );
    }
  } catch (error) {
    console.error(
      "[Phone Charging] Automatic completion failed:",
      error.message,
    );
  } finally {
    isRunning = false;
  }
};

const startPhoneChargingCompletionJob = () => {
  // Run once immediately when the server starts.
  completeExpiredPhoneChargingBookings();

  // Check for expired sessions every 30 seconds.
  const interval = setInterval(
    completeExpiredPhoneChargingBookings,
    30 * 1000,
  );

  return interval;
};

module.exports = { startPhoneChargingCompletionJob };