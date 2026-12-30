const express = require("express");

const {
  getPublicStores,
  getNearbyStores,
  getPublicStoreById,
  getPublicStoreByCode,
  getNearbyStoreRoadDistances,
  getCustomerLocationName,
  authorizeStoreByQr,
} = require("../controllers/publicStoreController");

const {
  getPhoneChargingAvailability,
  getPickMeLaterAvailability,
} = require("../controllers/bookingController");

const router = express.Router();

// Get active stores for the Customer app.
router.get("/", getPublicStores);

// Find active stores near the customer's current location.
router.get("/nearby", getNearbyStores);

router.post("/nearby/road-distances", getNearbyStoreRoadDistances);

// Get public Store details using its QR code.
router.get("/qr/:storeCode", getPublicStoreByCode);

// Authorize a Store QR code for protected booking and pickup operations.
router.post("/qr/:storeCode/authorize", authorizeStoreByQr);

// Customer location reverse Geocoding route ( optional anyway )
router.get("/location-name", getCustomerLocationName);

// Get public details of a single Store.
router.get("/:storeId", getPublicStoreById);

// Get booked Phone Charging times for a selected date.
router.get(
  "/:storeId/phone-charging/availability",
  getPhoneChargingAvailability,
);

// Get booked Pick Me Later times for a selected date.
router.get("/:storeId/pick-me-later/availability", getPickMeLaterAvailability);
module.exports = router;
