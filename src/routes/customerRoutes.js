
const express = require("express");

const {
    sendCustomerOtp,
    loginCustomer,
    getCustomerProfile,
    updateCustomerProfile,
} = require("../controllers/customerController");

const {
    getCustomerBookings,
    cancelCustomerBooking,
} = require("../controllers/bookingController");

const {
    getCustomerNotifications,
    markCustomerNotificationRead,
    markAllCustomerNotificationsRead,
} = require("../controllers/customerNotificationController");

const {
    sendOtpLimiter,
    verifyOtpLimiter,
} = require("../middleware/otpRateLimit");

const customerVerify = require("../middleware/customerVerify");

const router = express.Router();

// 1. Send OTP to the Customer.
router.post("/send-otp", sendOtpLimiter, sendCustomerOtp);

// 2. Login or register the Customer using OTP.
router.post("/login", verifyOtpLimiter, loginCustomer);

// 3. Fetch the authenticated Customer's profile.
router.get("/me", customerVerify, getCustomerProfile);

// 4. Update the authenticated Customer's profile.
router.patch("/me", customerVerify, updateCustomerProfile);

// Get the authenticated Customer's booking history.
router.get("/bookings", customerVerify, getCustomerBookings);

// Cancel a confirmed booking before its scheduled start time.
router.patch(
    "/bookings/:bookingId/cancel",
    customerVerify,
    cancelCustomerBooking
);

// Get Customer notifications.
router.get(
    "/notifications",
    customerVerify,
    getCustomerNotifications
);

// Mark one notification as read.
router.patch(
    "/notifications/:notificationId/read",
    customerVerify,
    markCustomerNotificationRead
);

// Mark all notifications as read.
router.patch(
    "/notifications/read-all",
    customerVerify,
    markAllCustomerNotificationsRead
);

module.exports = router;
