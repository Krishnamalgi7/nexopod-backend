const Store = require("../models/Store");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { fetchNominatimLocality } = require("../utils/nominatimUtils");

// 1. Get active stores for the Customer app.
const getPublicStores = async (req, res) => {
  try {
    const search =
      typeof req.query.search === "string" ? req.query.search.trim() : "";

    const service = req.query.service || "all";
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 10);

    const latitude =
      req.query.latitude !== undefined ? Number(req.query.latitude) : null;

    const longitude =
      req.query.longitude !== undefined ? Number(req.query.longitude) : null;

    const hasCoordinates = latitude !== null && longitude !== null;

    if (
      (latitude !== null && !Number.isFinite(latitude)) ||
      (longitude !== null && !Number.isFinite(longitude)) ||
      (hasCoordinates &&
        (latitude < -90 ||
          latitude > 90 ||
          longitude < -180 ||
          longitude > 180)) ||
      (latitude === null) !== (longitude === null)
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude and longitude are required.",
      });
    }

    // 2. Validate the search and filter parameters.
    if (search.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Search cannot exceed 100 characters.",
      });
    }

    if (!["all", "Phone Charging", "Pick Me Later"].includes(service)) {
      return res.status(400).json({
        success: false,
        message: "Invalid store service filter.",
      });
    }

    if (!Number.isInteger(page) || page < 1) {
      return res.status(400).json({
        success: false,
        message: "Page must be a positive integer.",
      });
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        message: "Limit must be between 1 and 50.",
      });
    }

    // 3. Show active stores, including legacy stores without a status field.
    const andConditions = [
      {
        $or: [{ isActive: true }, { isActive: { $exists: false } }],
      },
    ];

    // 4. Filter stores by the selected service.
    if (service !== "all") {
      andConditions.push({
        services: service,
      });
    }

    // 5. Search stores by name or physical address.
    if (search) {
      const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(escapedSearch, "i");

      andConditions.push({
        $or: [{ name: searchRegex }, { address: searchRegex }],
      });
    }

    const query = { $and: andConditions };
    const skip = (page - 1) * limit;

    // 6. Fetch stores and sort by straight-line distance when coordinates exist.
    let totalStores = 0;
    let stores = [];

    if (hasCoordinates) {
      const [result] = await Store.aggregate([
        {
          $geoNear: {
            near: {
              type: "Point",
              coordinates: [longitude, latitude],
            },
            key: "location",
            distanceField: "distanceInMeters",
            spherical: true,
            query,
          },
        },
        {
          $facet: {
            metadata: [{ $count: "totalStores" }],
            data: [
              { $skip: skip },
              { $limit: limit },
              {
                $project: {
                  name: 1,
                  address: 1,
                  addressLink: 1,
                  location: 1,
                  timings: 1,
                  services: 1,
                  weeklyTimings: 1,
                  image: 1,
                  images: 1,
                  createdAt: 1,
                  distanceInMeters: 1,
                  straightLineDistanceInMeters: "$distanceInMeters",
                },
              },
            ],
          },
        },
      ]);

      totalStores = result?.metadata?.[0]?.totalStores || 0;
      stores = result?.data || [];
    } else {
      [totalStores, stores] = await Promise.all([
        Store.countDocuments(query),

        Store.find(query)
          .select(
            "name address addressLink location timings services weeklyTimings image images createdAt",
          )
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
      ]);
    }

    const totalPages = Math.max(1, Math.ceil(totalStores / limit));

    // 7. Return the public store listing.
    return res.status(200).json({
      success: true,
      count: stores.length,
      pagination: {
        totalStores,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      data: stores,
    });
  } catch (error) {
    console.error("[PublicStores] Store listing failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch stores. Please try again.",
    });
  }
};

const getRoadDistances = async (latitude, longitude, stores) => {
  const apiKey = process.env.OLA_MAPS_API_KEY;

  // Keep the nearby-store response working if the key is missing.
  if (!apiKey) {
    console.warn("[NearbyStores] OLA_MAPS_API_KEY is missing.");

    return stores.map((store) => ({
      ...store,
      straightLineDistanceInMeters: store.distanceInMeters,
      roadDistanceInMeters: null,
      roadDurationInSeconds: null,
    }));
  }

  const results = new Map();

  // Distance Matrix Basic supports a maximum of 50 pairs.
  const batchSize = 50;

  for (let i = 0; i < stores.length; i += batchSize) {
    const batch = stores.slice(i, i + batchSize);

    const origin = `${latitude},${longitude}`;

    const destinations = batch
      .map((store) => {
        const [storeLongitude, storeLatitude] = store.location.coordinates;

        return `${storeLatitude},${storeLongitude}`;
      })
      .join("|");

    try {
      const url = new URL(
        "https://api.olamaps.io/routing/v1/distanceMatrix/basic",
      );

      url.searchParams.set("origins", origin);
      url.searchParams.set("destinations", destinations);
      url.searchParams.set("api_key", apiKey);

      const response = await fetch(url.toString());

      if (!response.ok) {
        throw new Error(`Ola Maps returned HTTP ${response.status}`);
      }

      const data = await response.json();

      const elements = data.rows?.[0]?.elements || [];

      batch.forEach((store, index) => {
        const element = elements[index];

        if (
          element?.status === "OK" &&
          Number.isFinite(element.distance) &&
          Number.isFinite(element.duration)
        ) {
          results.set(store._id.toString(), {
            roadDistanceInMeters: element.distance,
            roadDurationInSeconds: element.duration,
          });
        }
      });
    } catch (error) {
      console.error(
        "[NearbyStores] Road distance calculation failed:",
        error.message,
      );
    }
  }

  return stores.map((store) => {
    const roadDistance = results.get(store._id.toString());

    return {
      ...store,
      straightLineDistanceInMeters: store.distanceInMeters,
      roadDistanceInMeters: roadDistance?.roadDistanceInMeters ?? null,
      roadDurationInSeconds: roadDistance?.roadDurationInSeconds ?? null,
    };
  });
};

// Get active stores near the customer's current location.
const getNearbyStores = async (req, res) => {
  try {
    const latitude = Number(req.query.latitude);
    const longitude = Number(req.query.longitude);
    const radiusKm = Number(req.query.radius || 5);
    const service = req.query.service || "all";
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 10);

    // Validate coordinates.
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude and longitude are required.",
      });
    }

    if (![5, 10, 15].includes(radiusKm)) {
      return res.status(400).json({
        success: false,
        message: "Radius must be 5, 10, or 15 kilometres.",
      });
    }

    // Validate service filter.
    if (!["all", "Phone Charging", "Pick Me Later"].includes(service)) {
      return res.status(400).json({
        success: false,
        message: "Invalid store service filter.",
      });
    }

    // Validate pagination.
    if (!Number.isInteger(page) || page < 1) {
      return res.status(400).json({
        success: false,
        message: "Page must be a positive integer.",
      });
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        message: "Limit must be between 1 and 50.",
      });
    }

    const activeStoreCondition = {
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    };

    const nearbyQuery =
      service === "all"
        ? activeStoreCondition
        : {
            $and: [activeStoreCondition, { services: service }],
          };

    const skip = (page - 1) * limit;

    const result = await Store.aggregate([
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          key: "location",
          distanceField: "distanceInMeters",
          maxDistance: radiusKm * 1000,
          spherical: true,
          query: nearbyQuery,
        },
      },
      {
        $facet: {
          metadata: [{ $count: "totalStores" }],
          data: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                name: 1,
                address: 1,
                addressLink: 1,
                location: 1,
                timings: 1,
                services: 1,
                weeklyTimings: 1,
                image: 1,
                images: 1,
                distanceInMeters: 1,
              },
            },
          ],
        },
      },
    ]);

    const totalStores = result[0].metadata[0]?.totalStores || 0;
    const stores = result[0].data;
    const totalPages = Math.max(1, Math.ceil(totalStores / limit));

    return res.status(200).json({
      success: true,
      count: stores.length,
      radiusKm,
      pagination: {
        totalStores,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      data: stores,
    });
  } catch (error) {
    console.error("[NearbyStores] Nearby store search failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to find nearby stores. Please try again.",
    });
  }
};

// Calculate road distances for already-fetched nearby stores.
const getNearbyStoreRoadDistances = async (req, res) => {
  try {
    const { latitude, longitude, storeIds } = req.body;

    const lat = Number(latitude);
    const lng = Number(longitude);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude and longitude are required.",
      });
    }

    if (
      !Array.isArray(storeIds) ||
      storeIds.length === 0 ||
      storeIds.length > 100 ||
      !storeIds.every((id) => mongoose.Types.ObjectId.isValid(id))
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid store IDs are required.",
      });
    }

    const stores = await Store.find({
      _id: { $in: storeIds },
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    })
      .select("_id location")
      .lean();

    const results = await getRoadDistances(lat, lng, stores);

    return res.status(200).json({
      success: true,
      data: results.map((store) => ({
        _id: store._id,
        roadDistanceInMeters: store.roadDistanceInMeters,
        roadDurationInSeconds: store.roadDurationInSeconds,
      })),
    });
  } catch (error) {
    console.error(
      "[NearbyStores] Road distance endpoint failed:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to calculate road distances.",
    });
  }
};

// Get public details of a single Store.
const getPublicStoreById = async (req, res) => {
  try {
    const { storeId } = req.params;

    // 9. Validate the Store ID.
    if (!mongoose.Types.ObjectId.isValid(storeId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid store ID.",
      });
    }

    // 10. Fetch only active Stores, including legacy Stores.
    const store = await Store.findOne({
      _id: storeId,
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    })
      .select(
        "name address addressLink contactNumber timings services weeklyTimings image images createdAt",
      )
      .lean();

    // 11. Return an error if the Store is unavailable.
    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or currently unavailable.",
      });
    }

    // 12. Return the public Store details.
       // Calculate whether the Store is open on the current day (IST).
    const currentDay = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "long",
    })
      .format(new Date())
      .toLowerCase();

    const todayTiming = store.weeklyTimings?.[currentDay];
    const isOpen = Boolean(todayTiming && !todayTiming.isClosed);

    // Return the public Store details with today's opening status.
    return res.status(200).json({
      success: true,
      data: {
        ...store,
        isOpen,
        currentDay,
      },
    });
  } catch (error) {
    console.error("[PublicStores] Store details fetch failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch Store details. Please try again.",
    });
  }
};

// Get an active Store using its permanent QR code.
const getPublicStoreByCode = async (req, res) => {
  try {
    const storeCode = req.params.storeCode.trim().toUpperCase();

    if (!/^[A-F0-9]{32}$/.test(storeCode)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Store QR code.",
      });
    }

    const store = await Store.findOne({
      storeCode,
      isActive: true,
    })
      .select(
        "name address addressLink timings services weeklyTimings image images createdAt",
      )
      .lean();

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or currently unavailable.",
      });
    }

    return res.status(200).json({
      success: true,
      data: store,
    });
  } catch (error) {
    console.error("[PublicStores] QR lookup failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch Store details. Please try again.",
    });
  }
};

// Issue a short-lived authorization token after validating the Store QR code.
const authorizeStoreByQr = async (req, res) => {
  try {
    const storeCode =
      typeof req.params.storeCode === "string"
        ? req.params.storeCode.trim().toUpperCase()
        : "";

    const { expectedStoreId } = req.body;

    if (!/^[A-F0-9]{32}$/.test(storeCode)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Store QR code.",
      });
    }

    if (
      typeof expectedStoreId !== "string" ||
      !mongoose.Types.ObjectId.isValid(expectedStoreId)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid expected Store ID is required.",
      });
    }

    const store = await Store.findOne({
      storeCode,
      isActive: true,
    }).select("_id");

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or currently unavailable.",
      });
    }

    if (store._id.toString() !== expectedStoreId) {
      return res.status(403).json({
        success: false,
        message: "The scanned QR code does not belong to the selected Store.",
      });
    }

    const authorizationToken = jwt.sign(
      {
        purpose: "storeQrAuthorization",
        storeId: store._id.toString(),
      },
      process.env.JWT_SECRET,
      {
        expiresIn: "30m",
      },
    );

    return res.status(200).json({
      success: true,
      message: "Store QR authorization successful.",
      data: {
        authorizationToken,
        storeId: store._id,
        expiresIn: 1800,
      },
    });
  } catch (error) {
    console.error("[Store QR Authorization] Failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to authorize the Store QR code. Please try again.",
    });
  }
};

// Resolve a readable locality from customer coordinates using OpenStreetMap. // Customer location reverse Geocoding route ( optional anyway )
const getCustomerLocationName = async (req, res) => {
  try {
    const latitude = Number(req.query.latitude);
    const longitude = Number(req.query.longitude);

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude and longitude are required.",
      });
    }

    const locality = await fetchNominatimLocality(latitude, longitude);

    return res.status(200).json({
      success: true,
      data: { locality },
    });
  } catch (error) {
    console.error(
      "[CustomerLocation] Reverse geocoding failed:",
      error.message,
    );

    return res.status(502).json({
      success: false,
      message: "Unable to resolve your current area.",
    });
  }
};

// 13. Export public Store controller functions.
module.exports = {
  getPublicStores,
  getPublicStoreById,
  getPublicStoreByCode,
  getNearbyStores,
  getRoadDistances,
  getNearbyStoreRoadDistances,
  getCustomerLocationName,
  authorizeStoreByQr,
};
