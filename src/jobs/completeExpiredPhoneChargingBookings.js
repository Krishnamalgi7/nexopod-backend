const Booking = require("../models/Booking");

let isRunning = false;

const completeExpiredBookings = async () => {
  if (isRunning) return;

  isRunning = true;

  try {
    const now = new Date();

    // Automatically complete expired Phone Charging sessions.
    const phoneChargingResult = await Booking.updateMany(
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

    if (phoneChargingResult.modifiedCount > 0) {
      console.log(
        `[Phone Charging] Automatically completed ${phoneChargingResult.modifiedCount} expired session(s).`,
      );
    }
  } catch (error) {
    console.error(
      "[Booking] Automatic completion failed:",
      error.message,
    );
  } finally {
    isRunning = false;
  }
};

const startPhoneChargingCompletionJob = () => {
  // Run once immediately when the server starts.
  completeExpiredBookings();

  // Check expired bookings every 30 seconds.
  const interval = setInterval(completeExpiredBookings, 30 * 1000);

  return interval;
};

module.exports = { startPhoneChargingCompletionJob };