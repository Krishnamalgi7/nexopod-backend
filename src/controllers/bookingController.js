const bcrypt = require("bcrypt");
const mongoose = require("mongoose");
const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");
const { compressAndSaveImage } = require("../utils/imageUtils");
const Booking = require("../models/Booking");
const Store = require("../models/Store");
const { getIO } = require("../config/socket");
const Customer = require("../models/Customer");
const Notification = require("../models/Notification");
const CustomerNotification = require("../models/CustomerNotification");
const {
  generatePickupPin,
  hashPickupPin,
  encryptPickupPin,
  decryptPickupPin,
  generatePickerToken,
  hashPickerToken,
  encryptPickerToken,
} = require("../utils/pickMeLaterPinUtils");
const { verifyOtpLimiter } = require("../middleware/otpRateLimit");
const { randomInt } = require("crypto");
const pickMeLaterUploadRoot = path.resolve("uploads/pickme");

const notifyStoreBooking = (event, booking, customerName) => {
  try {
    getIO()
      .to(`store:${booking.storeId}`)
      .emit(event, {
        booking: {
          id: booking._id,
          service: booking.service,
          startAt: booking.startAt,
          serviceEndAt: booking.serviceEndAt,
          status: booking.status,
          customerName: customerName || booking.customerName || "Customer",
          customerPhone: booking.customerPhone,
          slotNumber: booking.slotNumber,
          durationMinutes: booking.durationMinutes,
        },
      });
  } catch (error) {
    console.error("[Socket] Booking notification failed:", error.message);
  }
};

const createStoreNotification = async (event, booking, customerName) => {
  const name = customerName || "Customer";

  try {
    const isNewBooking = event === "new_booking";
    const isCancelled = event === "booking_cancelled";

    await Notification.create({
      storeId: booking.storeId,
      bookingId: booking._id,
      type: event,
      title: isNewBooking
        ? "New Booking"
        : isCancelled
          ? "Booking Cancelled"
          : "Booking Completed",
      message: isNewBooking
        ? booking.service === "Phone Charging"
          ? `${name} booked Phone Charging — Slot ${booking.slotNumber} for ${booking.durationMinutes} minutes.`
          : `${name} booked ${booking.service}.`
        : isCancelled
          ? `${name} cancelled their ${booking.service} booking.`
          : `${name}'s ${booking.service} booking has been completed.`,
    });
  } catch (error) {
    console.error(
      "[Notifications] Failed to save notification:",
      error.message,
    );
  }

  notifyStoreBooking(event, booking, name);
};

const TIME_ZONE = "Asia/Kolkata";

// Generate a unique, customer-friendly booking reference.
const generateBookingReference = async () => {
  let bookingReference;

  do {
    bookingReference = `NXP-${String(randomInt(0, 100_000_000)).padStart(
      8,
      "0",
    )}`;
  } while (await Booking.exists({ bookingReference }));

  return bookingReference;
};

// Convert a date into the store's local day and time.
const getLocalDateTime = (date) => {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: TIME_ZONE,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h12",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return {
    day: values.weekday.toLowerCase(),
    time: `${values.hour}:${values.minute} ${values.dayPeriod.toUpperCase()}`,
  };
};

// Convert a 12-hour time into minutes for comparison.
const getMinutes = (time) => {
  const match = time.match(/^(\d{2}):(\d{2}) (AM|PM)$/);

  if (!match) return null;

  let hours = Number(match[1]);
  const minutes = Number(match[2]);

  if (hours < 1 || hours > 12 || minutes > 59) {
    return null;
  }

  if (match[3] === "AM" && hours === 12) hours = 0;
  if (match[3] === "PM" && hours !== 12) hours += 12;

  return hours * 60 + minutes;
};

// Validate the calendar date in a booking date-time string.
const isValidCalendarDate = (dateString) => {
  const [year, month, day] = dateString.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    year >= 1000 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

// Create a Phone Charging booking.
const createPhoneChargingBooking = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    const {
      storeId,
      slotNumber,
      durationMinutes,
      customerName,
      customerPhone,
    } = req.body;

    if (
      typeof storeId !== "string" ||
      !mongoose.Types.ObjectId.isValid(storeId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid store ID.",
      });
    }

    if (
      !Number.isInteger(slotNumber) ||
      slotNumber < 1 ||
      !Number.isInteger(durationMinutes) ||
      ![15, 30, 45, 60].includes(durationMinutes)
    ) {
      return res.status(400).json({
        success: false,
        message: "Select a valid slot and charging duration.",
      });
    }

    if (
      typeof customerName !== "string" ||
      customerName.trim().length < 2 ||
      customerName.trim().length > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid customer name.",
      });
    }

    if (typeof customerPhone !== "string" || !/^\d{10}$/.test(customerPhone)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid 10-digit phone number.",
      });
    }

    const store = await Store.findOne({
      _id: storeId,
      services: "Phone Charging",
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    }).select("weeklyTimings phoneChargingCapacity");

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or Phone Charging is unavailable.",
      });
    }

    const capacity = store.phoneChargingCapacity || 6;

    if (slotNumber > capacity) {
      return res.status(400).json({
        success: false,
        message: "Selected charging slot does not exist.",
      });
    }

    // Charging starts immediately after successful confirmation.
    const selectedStartAt = new Date();
    const serviceEndAt = new Date(
      selectedStartAt.getTime() + durationMinutes * 60 * 1000,
    );

    // Validate the current time against the store's weekly schedule.
    const localDateTime = getLocalDateTime(selectedStartAt);
    const dayTiming = store.weeklyTimings?.[localDateTime.day];

    if (!dayTiming || dayTiming.isClosed) {
      return res.status(400).json({
        success: false,
        message: "The store is currently closed.",
      });
    }

    const openingMinutes = getMinutes(dayTiming.openTime);
    const closingMinutes = getMinutes(dayTiming.closeTime);
    const selectedMinutes = getMinutes(localDateTime.time);

    if (
      openingMinutes === null ||
      closingMinutes === null ||
      selectedMinutes === null ||
      closingMinutes <= openingMinutes
    ) {
      return res.status(400).json({
        success: false,
        message: "The store's operating hours are invalid.",
      });
    }

    const serviceEndLocal = getLocalDateTime(serviceEndAt);
    const serviceEndMinutes = getMinutes(serviceEndLocal.time);

    if (
      selectedMinutes < openingMinutes ||
      serviceEndLocal.day !== localDateTime.day ||
      serviceEndMinutes === null ||
      serviceEndMinutes > closingMinutes
    ) {
      return res.status(400).json({
        success: false,
        message: "Selected duration exceeds the store's operating hours.",
      });
    }

    let booking = null;
    let storeUnavailable = false;
    let slotOccupied = false;

    await session.withTransaction(async () => {
      // Serialize simultaneous booking attempts for this store.
      const lockResult = await Store.updateOne(
        {
          _id: store._id,
          services: "Phone Charging",
          $or: [{ isActive: true }, { isActive: { $exists: false } }],
        },
        {
          $inc: { phoneChargingBookingVersion: 1 },
        },
        { session },
      );

      if (lockResult.matchedCount === 0) {
        storeUnavailable = true;
        return;
      }

      // Check whether this physical slot overlaps another session.
      const existingBooking = await Booking.findOne({
        storeId: store._id,
        service: "Phone Charging",
        slotNumber,
        status: "confirmed",
        startAt: { $lt: serviceEndAt },
        serviceEndAt: { $gt: selectedStartAt },
      })
        .session(session)
        .select("_id");

      if (existingBooking) {
        slotOccupied = true;
        return;
      }

      const createdBookings = await Booking.create(
        [
          {
            storeId: store._id,
            bookingReference: await generateBookingReference(),
            customerId: null,
            customerName: customerName.trim(),
            customerPhone,
            service: "Phone Charging",
            slotNumber,
            durationMinutes,
            startAt: selectedStartAt,
            serviceEndAt,
          },
        ],
        { session },
      );

      booking = createdBookings[0];
    });

    if (storeUnavailable) {
      return res.status(404).json({
        success: false,
        message: "Store is unavailable for Phone Charging.",
      });
    }

    if (slotOccupied) {
      return res.status(409).json({
        success: false,
        message: "This charging slot is already occupied.",
      });
    }

    if (!booking) {
      return res.status(500).json({
        success: false,
        message: "Unable to confirm the charging session.",
      });
    }

    await createStoreNotification("new_booking", booking, customerName.trim());

    return res.status(201).json({
      success: true,
      message: "Phone Charging session started successfully.",
      data: booking,
    });
  } catch (error) {
    console.error("[Booking] Phone Charging booking failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to create booking. Please try again.",
    });
  } finally {
    await session.endSession();
  }
};

// Create a Pick Me Later storage booking.
const createPickMeLaterBooking = async (req, res) => {
  let photoFolderPath = null;
  let bookingCreated = false;

  try {
    const {
      storeId,
      startAt,
      endAt,
      customerName,
      customerPhone,
      itemName,
      itemQuantity,
      items,
      assignPicker: assignPickerValue,
      pickerName,
      pickerPhone,
    } = req.body;

    const assignPicker =
      assignPickerValue === true || assignPickerValue === "true";

    if (
      typeof storeId !== "string" ||
      !mongoose.Types.ObjectId.isValid(storeId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid store ID.",
      });
    }

    const trimmedCustomerName =
      typeof customerName === "string" ? customerName.trim() : "";

    if (
      trimmedCustomerName.length < 2 ||
      trimmedCustomerName.length > 100 ||
      typeof customerPhone !== "string" ||
      !/^[0-9]{10}$/.test(customerPhone.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid customer name and 10-digit phone number.",
      });
    }

    let parsedItems = items;

    if (typeof parsedItems === "string") {
      try {
        parsedItems = JSON.parse(parsedItems);
      } catch {
        parsedItems = null;
      }
    }

    const submittedItems = Array.isArray(parsedItems)
      ? parsedItems
      : [{ name: itemName, quantity: itemQuantity }];

    const normalizedItems = submittedItems.map((item) => ({
      name: typeof item.name === "string" ? item.name.trim() : "",
      quantity: Number(item.quantity),
    }));

    if (
      normalizedItems.length < 1 ||
      normalizedItems.length > 20 ||
      normalizedItems.some(
        (item) =>
          item.name.length < 2 ||
          item.name.length > 100 ||
          !Number.isInteger(item.quantity) ||
          item.quantity < 1 ||
          item.quantity > 100,
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter 1 to 20 valid items with quantities between 1 and 100.",
      });
    }

    // Require 1 to 3 photos for every Pick Me Later booking.
    if (
      !Array.isArray(req.files) ||
      req.files.length < 1 ||
      req.files.length > 3
    ) {
      return res.status(400).json({
        success: false,
        message: "Please upload at least 1 and at most 3 item photos.",
      });
    }

    if (
      assignPicker !== "true" &&
      assignPicker !== "false" &&
      typeof assignPicker !== "boolean"
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid picker assignment selection.",
      });
    }

    const shouldAssignPicker = assignPicker === true || assignPicker === "true";

    const trimmedPickerName =
      typeof pickerName === "string" ? pickerName.trim() : "";

    const normalizedPickerPhone =
      typeof pickerPhone === "string" ? pickerPhone.trim() : "";

    if (
      shouldAssignPicker &&
      (trimmedPickerName.length < 2 ||
        trimmedPickerName.length > 100 ||
        !/^[0-9]{10}$/.test(normalizedPickerPhone))
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid picker name and 10-digit phone number.",
      });
    }

    if (
      typeof startAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        startAt,
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Provide a valid storage date and time with timezone.",
      });
    }

    const selectedStartAt = new Date(startAt);

    if (Number.isNaN(selectedStartAt.getTime())) {
      return res.status(400).json({
        success: false,
        message: "Invalid storage date and time.",
      });
    }

    if (!isValidCalendarDate(startAt.slice(0, 10))) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking calendar date.",
      });
    }

    // Require booking times to use exact minute precision.
    if (
      selectedStartAt.getUTCSeconds() !== 0 ||
      selectedStartAt.getUTCMilliseconds() !== 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Booking time must be selected in exact minutes.",
      });
    }

    // Reject storage times before the current minute.
    const currentMinute = Math.floor(Date.now() / 60000) * 60000;

    if (selectedStartAt.getTime() < currentMinute) {
      return res.status(400).json({
        success: false,
        message: "Please select a future storage time.",
      });
    }

    if (
      typeof endAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        endAt,
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Provide a valid collection date and time with timezone.",
      });
    }

    const selectedEndAt = new Date(endAt);

    if (
      Number.isNaN(selectedEndAt.getTime()) ||
      !isValidCalendarDate(endAt.slice(0, 10)) ||
      selectedEndAt.getUTCSeconds() !== 0 ||
      selectedEndAt.getUTCMilliseconds() !== 0 ||
      selectedEndAt <= selectedStartAt
    ) {
      return res.status(400).json({
        success: false,
        message: "Collection time must be after the storage start time.",
      });
    }

    // Find an active store that offers Pick Me Later.
    const store = await Store.findOne({
      _id: storeId,
      services: "Pick Me Later",
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    }).select("weeklyTimings");

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or Pick Me Later is unavailable.",
      });
    }

    // Validate a selected date-time against the store's weekly schedule.
    const validateStoreOperatingTime = (date) => {
      const localDateTime = getLocalDateTime(date);
      const dayTiming = store.weeklyTimings?.[localDateTime.day];

      if (!dayTiming || dayTiming.isClosed) {
        return {
          valid: false,
          message: "The store is closed on the selected day.",
        };
      }

      const openingMinutes = getMinutes(dayTiming.openTime);
      const closingMinutes = getMinutes(dayTiming.closeTime);
      const selectedMinutes = getMinutes(localDateTime.time);

      if (
        openingMinutes === null ||
        closingMinutes === null ||
        selectedMinutes === null ||
        closingMinutes <= openingMinutes
      ) {
        return {
          valid: false,
          message: "The store's operating hours are invalid.",
        };
      }

      if (
        selectedMinutes < openingMinutes ||
        selectedMinutes >= closingMinutes
      ) {
        return {
          valid: false,
          message: "Selected time is outside store operating hours.",
        };
      }

      return { valid: true };
    };

    // Validate storage time.
    const storageTimeValidation = validateStoreOperatingTime(selectedStartAt);

    if (!storageTimeValidation.valid) {
      return res.status(400).json({
        success: false,
        message: `Storage time: ${storageTimeValidation.message}`,
      });
    }

    // Validate collection time using the collection date's weekday.
    const collectionTimeValidation = validateStoreOperatingTime(selectedEndAt);

    if (!collectionTimeValidation.valid) {
      return res.status(400).json({
        success: false,
        message: `Collection time: ${collectionTimeValidation.message}`,
      });
    }

    // Save the storage booking.
    // Generate a secure pickup PIN for this booking.
    const pickupPin = shouldAssignPicker ? generatePickupPin() : null;

    const pinHash = pickupPin ? await hashPickupPin(pickupPin) : null;

    const pinEncrypted = pickupPin ? encryptPickupPin(pickupPin) : null;

    // Generate a secure pickup link token for an assigned picker.
    const pickerToken = shouldAssignPicker ? generatePickerToken() : null;

    const pickerTokenHash = pickerToken ? hashPickerToken(pickerToken) : null;

    const pickerTokenEncrypted = pickerToken
      ? encryptPickerToken(pickerToken)
      : null;

    // Save compressed item photos in a dedicated booking folder.
    const photoFolderName = randomUUID();
    photoFolderPath = path.join(pickMeLaterUploadRoot, photoFolderName);

    await fs.mkdir(photoFolderPath, { recursive: true });

    const itemPhotos = [];

    for (const file of req.files) {
      const filename = `${randomUUID()}.webp`;
      const destination = path.join(photoFolderPath, filename);

      await compressAndSaveImage(file, destination);

      itemPhotos.push({
        path: `/uploads/pickme/${photoFolderName}/${filename}`,
        filename,
      });
    }

    const booking = await Booking.create({
      storeId: store._id,
      bookingReference: await generateBookingReference(),
      customerId: null,
      customerName: trimmedCustomerName,
      customerPhone: customerPhone.trim(),
      service: "Pick Me Later",
      startAt: selectedStartAt,
      endAt: selectedEndAt,
      // Keep legacy fields for backward compatibility.
      itemName: normalizedItems[0].name,
      itemQuantity: normalizedItems[0].quantity,

      // Store all submitted items and common booking photos.
      items: normalizedItems,
      itemPhotos,

      assignPicker: shouldAssignPicker,
      pickerName: shouldAssignPicker ? trimmedPickerName : null,
      pickerPhone: shouldAssignPicker ? normalizedPickerPhone : null,
      pinHash,
      pinEncrypted,
      pinExpiresAt: shouldAssignPicker ? selectedEndAt : null,
      pickerTokenHash,
      pickerTokenEncrypted,
      pickerTokenExpiresAt: shouldAssignPicker ? selectedEndAt : null,
      pinAttempts: 0,
    });

    bookingCreated = true;

    await createStoreNotification("new_booking", booking, trimmedCustomerName);

    const bookingResponse = booking.toObject();

    delete bookingResponse.pinHash;
    delete bookingResponse.pinEncrypted;
    delete bookingResponse.pickerTokenHash;
    delete bookingResponse.pickerTokenEncrypted;

    return res.status(201).json({
      success: true,
      message: "Pick Me Later storage booking created successfully.",
      data: bookingResponse,
    });
  } catch (error) {
    // Remove uploaded photos if the booking was not created.
    if (photoFolderPath && !bookingCreated) {
      await fs
        .rm(photoFolderPath, {
          recursive: true,
          force: true,
        })
        .catch((cleanupError) => {
          console.error(
            "[Booking] Failed to clean up item photos:",
            cleanupError.message,
          );
        });
    }

    // Handle simultaneous booking attempts for the same Store and time.
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "This time is already booked. Please choose another time.",
      });
    }

    console.error("[Booking] Pick Me Later booking failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to create storage booking. Please try again.",
    });
  }
};

// Get cursor-paginated bookings grouped by service for the authenticated Shop Owner's store.
const getShopOwnerBookings = async (req, res) => {
  try {
    const limit = Number(req.query.limit || 20);
    const service = req.query.service || "all";
    const cursor = req.query.cursor;
    const search = req.query.search?.trim();

    // Validate pagination parameters.
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        message: "Invalid pagination parameters.",
      });
    }

    // Validate service filter.
    if (!["all", "Phone Charging", "Pick Me Later"].includes(service)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking service filter.",
      });
    }

    const query = {
      storeId: req.store._id,
    };

    if (service !== "all") {
      query.service = service;
    }

    // Search by booking reference, customer name, phone number, or service.
    if (search) {
      const searchRegex = new RegExp(
        search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "i",
      );

      query.$and = [
        {
          $or: [
            { bookingReference: searchRegex },
            { customerName: searchRegex },
            { customerPhone: searchRegex },
            { service: searchRegex },
          ],
        },
      ];
    }

    // Validate and apply the pagination cursor.
    if (cursor !== undefined) {
      if (typeof cursor !== "string") {
        return res.status(400).json({
          success: false,
          message: "Invalid booking cursor.",
        });
      }

      const cursorParts = cursor.split("|");

      if (
        cursorParts.length !== 2 ||
        Number.isNaN(new Date(cursorParts[0]).getTime()) ||
        !mongoose.Types.ObjectId.isValid(cursorParts[1])
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid booking cursor.",
        });
      }

      const cursorDate = new Date(cursorParts[0]);
      const cursorId = new mongoose.Types.ObjectId(cursorParts[1]);

      query.$or = [
        { createdAt: { $lt: cursorDate } },
        {
          createdAt: cursorDate,
          _id: { $lt: cursorId },
        },
      ];
    }

    // Fetch one extra booking to determine whether another page exists.
    const [fetchedBookings, serviceCounts] = await Promise.all([
      Booking.find(query)
        .select("+pinEncrypted")
        .populate("customerId", "name")
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean(),

      Booking.aggregate([
        {
          $match: {
            storeId: req.store._id,
            ...(service !== "all" ? { service } : {}),
          },
        },
        {
          $group: {
            _id: "$service",
            total: { $sum: 1 },
          },
        },
      ]),
    ]);

    const hasNextPage = fetchedBookings.length > limit;
    const bookings = fetchedBookings.slice(0, limit);

    const bookingsWithActions = bookings.map((booking) => {
      let nextAction = null;

      // Only Pick Me Later requires a Shop Owner completion action.
      if (
        booking.service === "Pick Me Later" &&
        booking.status === "confirmed"
      ) {
        nextAction = {
          label: "Mark Collected",
          status: "completed",
        };
      }

      return {
        ...booking,
        customerName:
          booking.customerName || booking.customerId?.name || "Customer",
        pickupPin:
          booking.service === "Pick Me Later" &&
          booking.assignPicker &&
          booking.pinEncrypted
            ? decryptPickupPin(booking.pinEncrypted)
            : null,
        pinEncrypted: undefined,
        nextAction,
      };
    });

    const phoneChargingBookings = bookingsWithActions.filter(
      (booking) => booking.service === "Phone Charging",
    );

    const pickMeLaterBookings = bookingsWithActions.filter(
      (booking) => booking.service === "Pick Me Later",
    );

    const phoneChargingCount =
      serviceCounts.find((item) => item._id === "Phone Charging")?.total || 0;

    const pickMeLaterCount =
      serviceCounts.find((item) => item._id === "Pick Me Later")?.total || 0;

    const totalBookings = serviceCounts.reduce(
      (total, item) => total + item.total,
      0,
    );

    // Build the cursor from the last booking returned.
    const lastBooking = bookings[bookings.length - 1];

    const nextCursor =
      hasNextPage && lastBooking
        ? `${lastBooking.createdAt.toISOString()}|${lastBooking._id}`
        : null;

    return res.status(200).json({
      success: true,
      message: "Store bookings fetched successfully.",
      data: {
        phoneCharging: {
          bookings: phoneChargingBookings,
          totalBookings: phoneChargingCount,
        },
        pickMeLater: {
          bookings: pickMeLaterBookings,
          totalBookings: pickMeLaterCount,
        },
        pagination: {
          totalBookings,
          limit,
          hasNextPage,
          nextCursor,
          service,
        },
      },
    });
  } catch (error) {
    console.error("[Booking] Failed to fetch store bookings:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch bookings.",
    });
  }
};

// Update a booking's status from the Shop Owner app.
const updatePhoneChargingBookingStatus = async (req, res) => {
  try {
    const { bookingId } = req.params;
    const { status } = req.body;

    if (!mongoose.Types.ObjectId.isValid(bookingId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking ID.",
      });
    }

    if (status !== "completed") {
      return res.status(400).json({
        success: false,
        message: "Invalid booking status.",
      });
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      storeId: req.store._id,
      service: "Pick Me Later",
    });

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found.",
      });
    }

    if (booking.service === "Phone Charging") {
      if (booking.status !== "confirmed" || status !== "completed") {
        return res.status(409).json({
          success: false,
          message: "Invalid Phone Charging booking status transition.",
        });
      }
    }

    if (booking.service === "Pick Me Later") {
      if (booking.status !== "confirmed" || status !== "completed") {
        return res.status(409).json({
          success: false,
          message:
            "Pick Me Later booking can only be completed when the phone is collected.",
        });
      }
    }

    const updatedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        storeId: req.store._id,
        status: booking.status,
      },
      {
        $set: { status },
      },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!updatedBooking) {
      return res.status(409).json({
        success: false,
        message:
          "Booking status has already changed. Please refresh and try again.",
      });
    }

    // Delete Pick Me Later photos after successful collection.
    if (
      booking.service === "Pick Me Later" &&
      Array.isArray(booking.itemPhotos) &&
      booking.itemPhotos.length > 0
    ) {
      const photoFolderNames = new Set();

      for (const photo of booking.itemPhotos) {
        const match =
          typeof photo.path === "string"
            ? photo.path.match(/^\/uploads\/pickme\/([^/]+)\//)
            : null;

        if (match) {
          photoFolderNames.add(match[1]);
        }
      }

      let photosRemoved = true;

      for (const folderName of photoFolderNames) {
        const folderPath = path.resolve(pickMeLaterUploadRoot, folderName);

        if (!folderPath.startsWith(`${pickMeLaterUploadRoot}${path.sep}`)) {
          photosRemoved = false;
          continue;
        }

        try {
          await fs.rm(folderPath, {
            recursive: true,
            force: true,
          });
        } catch (cleanupError) {
          photosRemoved = false;
          console.error(
            "[Booking] Failed to delete collected item photos:",
            cleanupError.message,
          );
        }
      }

      // Keep the booking and item details, but clear photo references
      // only when the photo folders have been removed successfully.
      if (photosRemoved) {
        await Booking.updateOne(
          { _id: booking._id },
          { $set: { itemPhotos: [] } },
        );

        updatedBooking.itemPhotos = [];
      }
    }

    if (status === "completed") {
      let customerName = "Customer";

      try {
        const customer = await Customer.findById(booking.customerId)
          .select("name")
          .lean();

        customerName = customer?.name || "Customer";
      } catch (error) {
        console.error("[Socket] Customer name lookup failed:", error.message);
      }

      await createStoreNotification(
        "booking_completed",
        updatedBooking,
        customerName,
      );
    }

    return res.status(200).json({
      success: true,
      message: "Booking status updated successfully.",
      data: {
        data: {
          booking: updatedBooking,
        },
      },
    });
  } catch (error) {
    console.error("[Booking] Failed to update booking status:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to update booking status.",
    });
  }
};

// slot based 26-11-26
const getPhoneChargingAvailability = async (req, res) => {
  try {
    const { storeId } = req.params;
    const { date } = req.query;

    if (!mongoose.Types.ObjectId.isValid(storeId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid store ID.",
      });
    }

    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        success: false,
        message: "Provide a valid date in YYYY-MM-DD format.",
      });
    }

    const [year, month, day] = date.split("-").map(Number);
    const dateCheck = new Date(Date.UTC(year, month - 1, day));

    if (
      year < 1000 ||
      dateCheck.getUTCFullYear() !== year ||
      dateCheck.getUTCMonth() !== month - 1 ||
      dateCheck.getUTCDate() !== day
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid calendar date.",
      });
    }

    // Confirm the Store is active and offers Phone Charging.
    const store = await Store.findOne({
      _id: storeId,
      services: "Phone Charging",
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    }).select("_id phoneChargingCapacity");

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or Phone Charging is unavailable.",
      });
    }

    const capacity = store.phoneChargingCapacity || 6;

    // Calculate the selected date boundaries in India time.
    const startOfDay = new Date(
      Date.UTC(year, month - 1, day) - 330 * 60 * 1000,
    );

    const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

    const now = new Date();

    // Fetch confirmed sessions that overlap the selected date.
    const bookings = await Booking.find({
      storeId: store._id,
      service: "Phone Charging",
      status: "confirmed",
      slotNumber: { $gte: 1, $lte: capacity },
      startAt: { $lt: endOfDay },
      serviceEndAt: { $gt: startOfDay },
    })
      .select("slotNumber startAt serviceEndAt -_id")
      .sort({ startAt: 1 })
      .lean();

    // Return every physical slot with its booking intervals.
    const slots = Array.from({ length: capacity }, (_, index) => {
      const slotNumber = index + 1;

      const slotBookings = bookings
        .filter((booking) => booking.slotNumber === slotNumber)
        .map((booking) => ({
          startAt: booking.startAt,
          serviceEndAt: booking.serviceEndAt,
        }));

      const isOccupied = slotBookings.some(
        (booking) =>
          new Date(booking.startAt) <= now &&
          new Date(booking.serviceEndAt) > now,
      );

      return {
        slotNumber,
        isOccupied,
        isAvailable: !isOccupied,
        bookedRanges: slotBookings,
      };
    });

    return res.status(200).json({
      success: true,
      message: "Phone Charging availability fetched successfully.",
      data: {
        date,
        capacity,
        slots,
      },
    });
  } catch (error) {
    console.error(
      "[Booking] Failed to fetch Phone Charging availability:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to fetch booking availability.",
    });
  }
};

// Get booking history for the authenticated Customer.
const getCustomerBookings = async (req, res) => {
  try {
    const bookings = await Booking.find({
      customerId: req.customer._id,
    })
      .populate("storeId", "name addressLink image")
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      message: "Customer bookings fetched successfully.",
      data: {
        bookings,
      },
    });
  } catch (error) {
    console.error(
      "[Booking] Failed to fetch Customer bookings:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to fetch booking history.",
    });
  }
};

// Cancel a confirmed booking from the Customer app.
const cancelCustomerBooking = async (req, res) => {
  try {
    const { bookingId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(bookingId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking ID.",
      });
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      customerId: req.customer._id,
    });

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found.",
      });
    }

    if (booking.status !== "confirmed") {
      return res.status(409).json({
        success: false,
        message: "Only confirmed bookings can be cancelled.",
      });
    }

    if (booking.startAt <= new Date()) {
      return res.status(400).json({
        success: false,
        message: "Bookings can only be cancelled before their start time.",
      });
    }

    const updatedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        customerId: req.customer._id,
        status: "confirmed",
        startAt: { $gt: new Date() },
      },
      {
        $set: { status: "cancelled" },
      },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!updatedBooking) {
      return res.status(409).json({
        success: false,
        message:
          "Booking could not be cancelled. Please refresh and try again.",
      });
    }

    let customerName = "Customer";

    const customer = await Customer.findById(req.customer._id)
      .select("name")
      .lean();

    customerName = customer?.name || "Customer";

    await createStoreNotification(
      "booking_cancelled",
      updatedBooking,
      customerName,
    );

    try {
      await CustomerNotification.create({
        customerId: req.customer._id,
        bookingId: updatedBooking._id,
        type: "booking_cancelled",
        title: "Booking Cancelled",
        message: `Your ${updatedBooking.service} booking has been cancelled successfully.`,
      });
    } catch (error) {
      console.error(
        "[Customer Notifications] Failed to save cancellation:",
        error.message,
      );
    }

    try {
      getIO()
        .to(`customer:${req.customer._id}`)
        .emit("booking_cancelled", {
          booking: {
            id: updatedBooking._id,
            service: updatedBooking.service,
            startAt: updatedBooking.startAt,
            status: updatedBooking.status,
          },
          message: "Your booking has been cancelled successfully.",
        });
    } catch (error) {
      console.error(
        "[Socket] Customer cancellation notification failed:",
        error.message,
      );
    }

    return res.status(200).json({
      success: true,
      message: "Booking cancelled successfully.",
      data: {
        booking: updatedBooking,
      },
    });
  } catch (error) {
    console.error("[Booking] Customer cancellation failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to cancel booking.",
    });
  }
};

// Get booked Pick Me Later storage times for a selected date.
const getPickMeLaterAvailability = async (req, res) => {
  try {
    const { storeId } = req.params;
    const { date } = req.query;

    if (!mongoose.Types.ObjectId.isValid(storeId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid store ID.",
      });
    }

    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        success: false,
        message: "Provide a valid date in YYYY-MM-DD format.",
      });
    }

    const [year, month, day] = date.split("-").map(Number);
    const dateCheck = new Date(Date.UTC(year, month - 1, day));

    if (
      year < 1000 ||
      dateCheck.getUTCFullYear() !== year ||
      dateCheck.getUTCMonth() !== month - 1 ||
      dateCheck.getUTCDate() !== day
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid calendar date.",
      });
    }

    // Confirm the Store is active and offers Pick Me Later.
    const store = await Store.findOne({
      _id: storeId,
      services: "Pick Me Later",
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    }).select("_id");

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "Store not found or Pick Me Later is unavailable.",
      });
    }

    // Calculate the selected date boundaries in India time.
    const startOfDay = new Date(
      Date.UTC(year, month - 1, day) - 330 * 60 * 1000,
    );

    const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

    const bookings = await Booking.find({
      storeId: store._id,
      service: "Pick Me Later",
      status: "confirmed",
      startAt: { $lt: endOfDay },
      endAt: { $gt: startOfDay },
    })
      .select("startAt endAt -_id")
      .sort({ startAt: 1 })
      .lean();

    return res.status(200).json({
      success: true,
      message: "Pick Me Later availability fetched successfully.",
      data: {
        date,
        bookedTimes: bookings.map((booking) => booking.startAt),
      },
    });
  } catch (error) {
    console.error(
      "[Booking] Failed to fetch Pick Me Later availability:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to fetch storage availability.",
    });
  }
};

// Verify the nominated picker using their secure link token and six-digit PIN.
const verifyPickMeLaterPicker = async (req, res) => {
  try {
    const { token } = req.params;
    const { pin } = req.body;

    if (
      typeof token !== "string" ||
      !/^[a-fA-F0-9]{64}$/.test(token) ||
      typeof pin !== "string" ||
      !/^[0-9]{6}$/.test(pin)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid pickup link or PIN.",
      });
    }

    const now = new Date();
    const tokenHash = hashPickerToken(token);

    const booking = await Booking.findOne({
      pickerTokenHash: tokenHash,
      service: "Pick Me Later",
      status: "confirmed",
      assignPicker: true,
      pickerTokenExpiresAt: { $gt: now },
      pinExpiresAt: { $gt: now },
      pickerTokenUsedAt: null,
      pinUsedAt: null,
      pickerVerifiedAt: null,
      pinAttempts: { $lt: 5 },
    }).select("+pickerTokenHash +pinHash");

    if (!booking) {
      return res.status(400).json({
        success: false,
        message: "Pickup link is invalid, expired, or already used.",
      });
    }

    const isPinValid = await bcrypt.compare(pin, booking.pinHash);

    if (!isPinValid) {
      await Booking.updateOne(
        {
          _id: booking._id,
          status: "confirmed",
          pinAttempts: { $lt: 5 },
          pinUsedAt: null,
          pickerVerifiedAt: null,
        },
        {
          $inc: { pinAttempts: 1 },
        },
      );

      return res.status(400).json({
        success: false,
        message: "Incorrect PIN. Please try again.",
      });
    }

    // Atomically consume the token and PIN to prevent reuse.
    const verifiedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        pickerTokenHash: tokenHash,
        pickerTokenExpiresAt: { $gt: now },
        pinExpiresAt: { $gt: now },
        pickerTokenUsedAt: null,
        pinUsedAt: null,
        pickerVerifiedAt: null,
        pinAttempts: { $lt: 5 },
      },
      {
        $set: {
          pickerVerifiedAt: now,
          pinUsedAt: now,
          pickerTokenUsedAt: now,
        },
      },
      { new: true },
    ).select("_id pickerName pickerVerifiedAt");

    if (!verifiedBooking) {
      return res.status(409).json({
        success: false,
        message:
          "Pickup verification could not be completed. Please try again.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Picker verified successfully.",
      data: {
        bookingId: verifiedBooking._id,
        pickerName: verifiedBooking.pickerName,
        verifiedAt: verifiedBooking.pickerVerifiedAt,
      },
    });
  } catch (error) {
    console.error("[Pick Me Later] Picker verification failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to verify picker.",
    });
  }
};

module.exports = {
  createPhoneChargingBooking,
  getShopOwnerBookings,
  updatePhoneChargingBookingStatus,
  getPhoneChargingAvailability,
  getCustomerBookings,
  createPickMeLaterBooking,
  getPickMeLaterAvailability,
  cancelCustomerBooking,
  verifyPickMeLaterPicker,
};
