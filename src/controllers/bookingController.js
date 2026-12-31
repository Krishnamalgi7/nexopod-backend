const bcrypt = require("bcrypt");
const mongoose = require("mongoose");
const fs = require("fs/promises");
const path = require("path");
const { randomUUID, randomBytes, randomInt } = require("crypto");
const { compressAndSaveImage } = require("../utils/imageUtils");
const Booking = require("../models/Booking");
const Store = require("../models/Store");
const { getIO } = require("../config/socket");
const Customer = require("../models/Customer");
const Notification = require("../models/Notification");
const CustomerNotification = require("../models/CustomerNotification");
const {
  hashPickupPin,
  encryptPickupPin,
  generatePickerToken,
  hashPickerToken,
  encryptPickerToken,
} = require("../utils/pickMeLaterPinUtils");
const { getPickMeLaterSmsRecipients } = require("../utils/pickMeLaterSms");
const { sendSms } = require("../services/smsService");
const { buildPickMeLaterSms } = require("../services/smsTemplates");
const pickMeLaterUploadRoot = path.resolve("uploads/pickme");
const PHONE_CHARGING_PRICES = require("../config/phoneChargingPricing");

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
      pin,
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

    // Get price from backend configuration.
    const phoneChargingAmount = PHONE_CHARGING_PRICES[durationMinutes];

    if (
      typeof phoneChargingAmount !== "number" ||
      !Number.isFinite(phoneChargingAmount) ||
      phoneChargingAmount < 0
    ) {
      return res.status(500).json({
        success: false,
        message: "Phone Charging price is not configured.",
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

    if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid 4-digit PIN.",
      });
    }

    const pinHash = await hashPickupPin(pin);
    const pinEncrypted = encryptPickupPin(pin);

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
            pinHash,
            pinEncrypted,
            pinAttempts: 0,
            service: "Phone Charging",
            slotNumber,
            durationMinutes,
            phoneChargingAmount,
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

    const bookingResponse = booking.toObject();
    delete bookingResponse.pinHash;
    delete bookingResponse.pinEncrypted;

    return res.status(201).json({
      success: true,
      message: "Phone Charging session started successfully.",
      data: bookingResponse,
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

// Create a Phone Charging booking for the authenticated Shop Owner.
const createShopOwnerPhoneChargingBooking = (req, res) => {
  req.body = {
    ...req.body,
    storeId: req.store._id.toString(),
  };

  return createPhoneChargingBooking(req, res);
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
      items,
      assignPicker: assignPickerValue,
      pickerName,
      pickerPhone,
      pickers,
      pickupPin,
      termsAccepted,
    } = req.body;

    if (
      assignPickerValue !== true &&
      assignPickerValue !== false &&
      assignPickerValue !== "true" &&
      assignPickerValue !== "false"
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid picker assignment value.",
      });
    }

    const shouldAssignPicker =
      assignPickerValue === true || assignPickerValue === "true";

    if (termsAccepted !== true && termsAccepted !== "true") {
      return res.status(400).json({
        success: false,
        message: "Please accept the terms and conditions to continue.",
      });
    }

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

    if (!Array.isArray(parsedItems)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid list of items.",
      });
    }

    const normalizedItems = parsedItems.map((item) => ({
      name: typeof item.name === "string" ? item.name.trim() : "",
    }));

    if (
      normalizedItems.length < 1 ||
      normalizedItems.length > 20 ||
      normalizedItems.some(
        (item) => item.name.length < 2 || item.name.length > 100,
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter 1 to 20 valid item names.",
      });
    }

    const estimatedPayableAmount = normalizedItems.length * 15;

    // Require exactly one photo for every Pick Me Later item.
    if (
      !Array.isArray(req.files) ||
      req.files.length !== normalizedItems.length
    ) {
      return res.status(400).json({
        success: false,
        message: "Please upload exactly one photo for each item.",
      });
    }

    let parsedPickers = pickers;

    if (typeof parsedPickers === "string") {
      try {
        parsedPickers = JSON.parse(parsedPickers);
      } catch {
        parsedPickers = null;
      }
    }

    // Support both the existing single-picker request and future multiple pickers.
    const submittedPickers =
      Array.isArray(parsedPickers) && parsedPickers.length > 0
        ? parsedPickers
        : [{ pickerName, pickerPhone }];

    if (
      shouldAssignPicker &&
      submittedPickers.some(
        (picker) =>
          !picker || typeof picker !== "object" || Array.isArray(picker),
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid picker details. Please check the picker list.",
      });
    }

    const normalizedPickers = shouldAssignPicker
      ? submittedPickers.map((picker) => ({
          pickerName:
            typeof picker.pickerName === "string"
              ? picker.pickerName.trim()
              : "",
          pickerPhone:
            typeof picker.pickerPhone === "string"
              ? picker.pickerPhone.trim()
              : "",
        }))
      : [];

    const pickerPhones = normalizedPickers.map((picker) => picker.pickerPhone);

    if (
      shouldAssignPicker &&
      (normalizedPickers.length < 1 ||
        normalizedPickers.length > 20 ||
        normalizedPickers.some(
          (picker) =>
            picker.pickerName.length < 2 ||
            picker.pickerName.length > 100 ||
            !/^[0-9]{10}$/.test(picker.pickerPhone),
        ) ||
        new Set(pickerPhones).size !== pickerPhones.length)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Enter 1 to 20 valid pickers with unique 10-digit mobile numbers.",
      });
    }

    if (!/^\d{4}$/.test(pickupPin || "")) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid 4-digit pickup PIN.",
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
    // Securely store the customer-created pickup PIN.
    const customerPickupPin = pickupPin;

    const pinHash = customerPickupPin
      ? await hashPickupPin(customerPickupPin)
      : null;

    const pinEncrypted = customerPickupPin
      ? encryptPickupPin(customerPickupPin)
      : null;

    // Development testing only: display the pickup PIN in the backend terminal.
    if (process.env.NODE_ENV !== "production" && customerPickupPin) {
      console.log(
        `[Pick Me Later] Development pickup PIN: ${customerPickupPin}`,
      );
    }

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

    for (let index = 0; index < req.files.length; index++) {
      const file = req.files[index];
      const filename = `${randomUUID()}.webp`;
      const destination = path.join(photoFolderPath, filename);

      await compressAndSaveImage(file, destination);

      const photo = {
        path: `/uploads/pickme/${photoFolderName}/${filename}`,
        filename,
      };

      // Attach this photo to its corresponding item.
      normalizedItems[index].photo = photo;

      // Keep the legacy booking-level photo list for compatibility.
      itemPhotos.push(photo);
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
      // Store all submitted item names and common booking photos.
      items: normalizedItems,
      estimatedPayableAmount,
      itemPhotos,

      assignPicker: shouldAssignPicker,
      // Keep legacy fields populated using the first assigned picker.
      pickerName: shouldAssignPicker ? normalizedPickers[0].pickerName : null,
      pickerPhone: shouldAssignPicker ? normalizedPickers[0].pickerPhone : null,
      // Each picker gets an independent verification and collection session.
      pickers: normalizedPickers.map((picker, index) => ({
        serialNumber: index + 1,
        pickerName: picker.pickerName,
        pickerPhone: picker.pickerPhone,
        verifiedAt: null,
        pinAttempts: 0,
      })),
      termsAccepted: true,
      termsAcceptedAt: new Date(),
      pinHash,
      pinEncrypted,
      pinExpiresAt: selectedEndAt,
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

    const frontendUrl = (
      process.env.CLIENT_URL || "http://localhost:3000"
    ).replace(/\/$/, "");

    // Display the pickup link for manual testing during development.
    const pickerAccessLink = pickerToken
      ? `${frontendUrl}/picker/verify?token=${encodeURIComponent(pickerToken)}`
      : null;

    const selfCollectionAccessLink = `${frontendUrl}/picker/verify?bookingReference=${encodeURIComponent(booking.bookingReference)}`;

    // Prepare and send Pick Me Later SMS notifications.
const smsRecipients = getPickMeLaterSmsRecipients(booking, {
  pickerAccessLink,
  selfCollectionAccessLink,
  pickupPin: customerPickupPin,
});

for (const recipient of smsRecipients) {
  try {
    const message = buildPickMeLaterSms({
      recipientType: recipient.recipientType,
      bookingReference: recipient.bookingReference,
      accessLink: recipient.accessLink,
      pickupPin: recipient.pickupPin,
    });

    const result = await sendSms({
      to: recipient.phone,
      message,
      purpose: `pick_me_later_${recipient.recipientType}`,
    });

    console.info("[Pick Me Later SMS]", {
      recipientType: recipient.recipientType,
      status: result.status,
    });
  } catch (smsError) {
    // SMS failure must not cancel an already-created booking.
    console.error("[Pick Me Later SMS] Delivery failed:", {
      recipientType: recipient.recipientType,
      message: smsError.message,
    });
  }
}

    // Development testing only: display the appropriate collection link.
    if (process.env.NODE_ENV !== "production") {
      if (pickerAccessLink) {
        console.info(
          "[Pick Me Later] Assigned picker access link:",
          pickerAccessLink,
        );
      }

      if (selfCollectionAccessLink) {
        console.info(
          "[Pick Me Later] Self-collection access link:",
          selfCollectionAccessLink,
        );
      }
    }

    return res.status(201).json({
      success: true,
      message: "Pick Me Later storage booking created successfully.",
      data: {
        ...bookingResponse,
        pickerAccessLink,
        selfCollectionAccessLink,
      },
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
    const status = req.query.status || "all";
    const dateFilter = req.query.dateFilter || "all";
    const selectedDate = req.query.date;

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

    // Validate booking status filter.
    if (!["all", "confirmed", "completed", "cancelled"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking status filter.",
      });
    }

    // Validate booking date filter.
    if (!["all", "today", "last7days", "month", "year"].includes(dateFilter)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking date filter.",
      });
    }

    const dateFormats = {
      today: /^\d{4}-\d{2}-\d{2}$/,
      month: /^\d{4}-\d{2}$/,
      year: /^\d{4}$/,
    };

    if (
      !["all", "last7days"].includes(dateFilter) &&
      selectedDate !== undefined &&
      (typeof selectedDate !== "string" ||
        !dateFormats[dateFilter].test(selectedDate))
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid selected booking date.",
      });
    }

    // Calculate booking date range using Asia/Kolkata timezone.
    const IST_OFFSET_MS = 330 * 60 * 1000;
    const now = new Date();

    let dateRangeStart;
    let dateRangeEnd;

    if (dateFilter === "all") {
      // No date range is required when all bookings are requested.
    } else if (dateFilter === "last7days") {
      dateRangeEnd = now;
      dateRangeStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else {
      // Get the current date in Asia/Kolkata.
      const istNow = new Date(now.getTime() + IST_OFFSET_MS);

      const currentYear = istNow.getUTCFullYear();
      const currentMonth = istNow.getUTCMonth() + 1;
      const currentDay = istNow.getUTCDate();

      let year;
      let month = 1;
      let day = 1;

      if (dateFilter === "today") {
        const parts = (
          selectedDate ||
          `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(currentDay).padStart(2, "0")}`
        )
          .split("-")
          .map(Number);

        [year, month, day] = parts;
      } else if (dateFilter === "month") {
        const parts = (
          selectedDate ||
          `${currentYear}-${String(currentMonth).padStart(2, "0")}`
        )
          .split("-")
          .map(Number);

        [year, month] = parts;
      } else {
        year = Number(selectedDate || currentYear);
      }

      // Validate actual calendar values, not only the string format.
      const validDate =
        year >= 1000 &&
        year <= 9999 &&
        month >= 1 &&
        month <= 12 &&
        day >= 1 &&
        day <= new Date(Date.UTC(year, month, 0)).getUTCDate();

      if (!validDate) {
        return res.status(400).json({
          success: false,
          message: "Invalid calendar date selected.",
        });
      }

      const startUtc = Date.UTC(year, month - 1, day);

      let endUtc;

      if (dateFilter === "today") {
        endUtc = startUtc + 24 * 60 * 60 * 1000;
      } else if (dateFilter === "month") {
        endUtc = Date.UTC(year, month, 1);
      } else {
        endUtc = Date.UTC(year + 1, 0, 1);
      }

      dateRangeStart = new Date(startUtc - IST_OFFSET_MS);
      dateRangeEnd = new Date(endUtc - IST_OFFSET_MS);
    }

    const query = {
      storeId: req.store._id,
    };

    if (dateFilter !== "all") {
      query.createdAt = {
        $gte: dateRangeStart,
        $lt: dateRangeEnd,
      };
    }

    if (service !== "all") {
      query.service = service;
    }

    if (status !== "all") {
      query.status = status;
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
        .populate("customerId", "name")
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean(),

      Booking.aggregate([
        {
          $match: {
            storeId: req.store._id,
            ...(dateFilter !== "all"
              ? {
                  createdAt: {
                    $gte: dateRangeStart,
                    $lt: dateRangeEnd,
                  },
                }
              : {}),
            ...(service !== "all" ? { service } : {}),
            ...(status !== "all" ? { status } : {}),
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
      const remainingItems =
        booking.service === "Pick Me Later"
          ? (booking.items || []).filter(
              (item) => item.collectionStatus === "available",
            ).length
          : null;

      return {
        ...booking,
        customerName:
          booking.customerName || booking.customerId?.name || "Customer",
        remainingItems,
        remainingAmount: remainingItems === null ? null : remainingItems * 15,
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
          status,
        },
      },
    });
  } catch (error) {
    console.error("[Booking] Failed to fetch store bookings :", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch bookings.",
    });
  }
};

// Get bookings for a selected store from the Super Admin dashboard.
const getSuperAdminStoreBookings = async (req, res) => {
  const { storeId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(storeId)) {
    return res.status(400).json({
      success: false,
      message: "Invalid store ID.",
    });
  }

  req.store = { _id: new mongoose.Types.ObjectId(storeId) };

  return getShopOwnerBookings(req, res);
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
      service: "Phone Charging",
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
        prices: PHONE_CHARGING_PRICES,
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

// Verify a customer for self-collection and issue an independent collection session.
const verifyPickMeLaterCustomer = async (req, res) => {
  try {
    const { bookingReference, customerPhone, pin } = req.body;

    if (
      typeof bookingReference !== "string" ||
      !/^NXP-[0-9]{8}$/.test(bookingReference.trim()) ||
      typeof customerPhone !== "string" ||
      !/^[0-9]{10}$/.test(customerPhone.trim()) ||
      typeof pin !== "string" ||
      !/^[0-9]{4}$/.test(pin)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking reference, mobile number, or PIN.",
      });
    }

    const now = new Date();
    const normalizedReference = bookingReference.trim();
    const normalizedPhone = customerPhone.trim();

    const booking = await Booking.findOne({
      bookingReference: normalizedReference,
      customerPhone: normalizedPhone,
      service: "Pick Me Later",
      status: "confirmed",
      pinExpiresAt: { $gt: now },
      pinAttempts: { $lt: 5 },
    }).select("+pinHash");

    if (!booking || !booking.pinHash) {
      return res.status(400).json({
        success: false,
        message: "Booking details or pickup PIN are incorrect.",
      });
    }

    if (
      !req.storeQrAuthorization ||
      req.storeQrAuthorization.storeId !== booking.storeId.toString()
    ) {
      return res.status(403).json({
        success: false,
        message: "Please scan the QR code of the Store linked to this booking.",
      });
    }

    const isPinValid = await bcrypt.compare(pin, booking.pinHash);

    if (!isPinValid) {
      await Booking.updateOne(
        {
          _id: booking._id,
          status: "confirmed",
          pinExpiresAt: { $gt: now },
          pinAttempts: { $lt: 5 },
        },
        {
          $inc: { pinAttempts: 1 },
        },
      );

      return res.status(400).json({
        success: false,
        message: "Booking details or pickup PIN are incorrect.",
      });
    }

    // Generate an independent session for customer self-collection.
    const sessionToken = randomBytes(32).toString("hex");
    const sessionTokenHash = hashPickerToken(sessionToken);
    const sessionExpiresAt = booking.endAt;

    const verifiedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        service: "Pick Me Later",
        status: "confirmed",
        customerPhone: normalizedPhone,
        pinExpiresAt: { $gt: now },
        pinAttempts: { $lt: 5 },
      },
      {
        $set: {
          customerVerifiedAt: now,
          customerSessionTokenHash: sessionTokenHash,
          customerSessionTokenExpiresAt: sessionExpiresAt,
        },
      },
      { new: true },
    ).select(
      "_id bookingReference customerName customerPhone items itemPhotos",
    );

    if (!verifiedBooking) {
      return res.status(409).json({
        success: false,
        message:
          "Customer verification could not be completed. Please try again.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Customer verified successfully.",
      data: {
        bookingId: verifiedBooking._id,
        bookingReference: verifiedBooking.bookingReference,
        customerName: verifiedBooking.customerName,
        verifiedAt: now,
        sessionToken,
        sessionExpiresAt,
        items: verifiedBooking.items,
        itemPhotos: verifiedBooking.itemPhotos,
      },
    });
  } catch (error) {
    console.error(
      "[Pick Me Later] Customer verification failed:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to verify customer.",
    });
  }
};

// Verify an assigned picker and issue an independent collection session.
const verifyPickMeLaterPicker = async (req, res) => {
  try {
    const { token } = req.params;
    const { pin, pickerPhone } = req.body;

    if (
      typeof token !== "string" ||
      !/^[a-fA-F0-9]{64}$/.test(token) ||
      typeof pin !== "string" ||
      !/^[0-9]{4}$/.test(pin) ||
      typeof pickerPhone !== "string" ||
      !/^[0-9]{10}$/.test(pickerPhone.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid pickup link, mobile number, or PIN.",
      });
    }

    const now = new Date();
    const tokenHash = hashPickerToken(token);
    const normalizedPhone = pickerPhone.trim();

    const booking = await Booking.findOne({
      pickerTokenHash: tokenHash,
      service: "Pick Me Later",
      status: "confirmed",
      assignPicker: true,
      pickerTokenExpiresAt: { $gt: now },
      pinExpiresAt: { $gt: now },
    }).select("+pickerTokenHash +pinHash");

    if (!booking) {
      return res.status(400).json({
        success: false,
        message: "Pickup link is invalid or expired.",
      });
    }

    if (
      !req.storeQrAuthorization ||
      req.storeQrAuthorization.storeId !== booking.storeId.toString()
    ) {
      return res.status(403).json({
        success: false,
        message: "Please scan the QR code of the Store linked to this booking.",
      });
    }

    const picker = booking.pickers.find(
      (entry) => entry.pickerPhone === normalizedPhone,
    );

    if (!picker) {
      return res.status(400).json({
        success: false,
        message: "Mobile number or pickup PIN is incorrect.",
      });
    }

    if (picker.pinAttempts >= 5) {
      return res.status(429).json({
        success: false,
        message: "Maximum verification attempts reached.",
      });
    }

    const isPinValid = await bcrypt.compare(pin, booking.pinHash);

    if (!isPinValid) {
      await Booking.updateOne(
        {
          _id: booking._id,
          status: "confirmed",
          pickers: {
            $elemMatch: {
              serialNumber: picker.serialNumber,
              pickerPhone: normalizedPhone,
              pinAttempts: { $lt: 5 },
            },
          },
        },
        {
          $inc: {
            "pickers.$.pinAttempts": 1,
          },
        },
      );

      return res.status(400).json({
        success: false,
        message: "Mobile number or pickup PIN is incorrect.",
      });
    }

    // Generate an independent session for this picker.
    const sessionToken = randomBytes(32).toString("hex");
    const sessionTokenHash = hashPickerToken(sessionToken);

    // Keep the session valid only until the booking collection deadline.
    const sessionExpiresAt = booking.endAt;

    const verifiedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        service: "Pick Me Later",
        status: "confirmed",
        pickerTokenHash: tokenHash,
        pickerTokenExpiresAt: { $gt: now },
        pinExpiresAt: { $gt: now },
        pickers: {
          $elemMatch: {
            serialNumber: picker.serialNumber,
            pickerPhone: normalizedPhone,
            pinAttempts: { $lt: 5 },
          },
        },
      },
      {
        $set: {
          "pickers.$.verifiedAt": now,
          "pickers.$.sessionTokenHash": sessionTokenHash,
          "pickers.$.sessionTokenExpiresAt": sessionExpiresAt,
        },
      },
      { new: true },
    ).select("_id pickers items itemPhotos");

    if (!verifiedBooking) {
      return res.status(409).json({
        success: false,
        message:
          "Picker verification could not be completed. Please try again.",
      });
    }

    const verifiedPicker = verifiedBooking.pickers.find(
      (entry) => entry.serialNumber === picker.serialNumber,
    );

    console.info(
      `[Pick Me Later] Picker verification successful. Booking: ${verifiedBooking._id}, Picker: ${verifiedPicker.serialNumber}`,
    );

    return res.status(200).json({
      success: true,
      message: "Picker verified successfully.",
      data: {
        bookingId: verifiedBooking._id,
        pickerName: verifiedPicker.pickerName,
        pickerSerialNumber: verifiedPicker.serialNumber,
        verifiedAt: verifiedPicker.verifiedAt,
        sessionToken,
        sessionExpiresAt: verifiedPicker.sessionTokenExpiresAt,
        items: verifiedBooking.items,
        itemPhotos: verifiedBooking.itemPhotos,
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

// Verify a picker using the Store QR flow and issue an independent collection session.
const verifyPickMeLaterPickerByStore = async (req, res) => {
  try {
    const { storeId, pickerPhone, pin } = req.body;

    if (
      typeof storeId !== "string" ||
      !mongoose.Types.ObjectId.isValid(storeId) ||
      typeof pickerPhone !== "string" ||
      !/^[0-9]{10}$/.test(pickerPhone.trim()) ||
      typeof pin !== "string" ||
      !/^[0-9]{4}$/.test(pin)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid store ID, mobile number, or PIN.",
      });
    }

    const now = new Date();
    const normalizedPhone = pickerPhone.trim();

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

    // Find customer bookings and assigned-picker bookings for this number.
    const [customerBookings, pickerBookings] = await Promise.all([
      Booking.find({
        storeId: store._id,
        service: "Pick Me Later",
        status: "confirmed",
        customerPhone: normalizedPhone,
        pinExpiresAt: { $gt: now },
        pinAttempts: { $lt: 5 },
      }).select("+pinHash"),

      Booking.find({
        storeId: store._id,
        service: "Pick Me Later",
        status: "confirmed",
        assignPicker: true,
        pinExpiresAt: { $gt: now },
        pickers: {
          $elemMatch: {
            pickerPhone: normalizedPhone,
            pinAttempts: { $lt: 5 },
          },
        },
      }).select("+pinHash"),
    ]);

    const matchingCustomers = [];
    const matchingPickers = [];

    for (const booking of customerBookings) {
      if (booking.pinHash && (await bcrypt.compare(pin, booking.pinHash))) {
        matchingCustomers.push(booking);
      }
    }

    for (const booking of pickerBookings) {
      const picker = booking.pickers.find(
        (entry) => entry.pickerPhone === normalizedPhone,
      );

      if (
        picker &&
        picker.pinAttempts < 5 &&
        booking.pinHash &&
        (await bcrypt.compare(pin, booking.pinHash))
      ) {
        matchingPickers.push({ booking, picker });
      }
    }

    const totalMatches = matchingCustomers.length + matchingPickers.length;

    if (totalMatches === 0) {
      // Count failed attempts for eligible customer and picker bookings.
      await Promise.all([
        ...customerBookings.map((booking) =>
          Booking.updateOne(
            {
              _id: booking._id,
              pinAttempts: { $lt: 5 },
            },
            { $inc: { pinAttempts: 1 } },
          ),
        ),
        ...pickerBookings.map((booking) =>
          Booking.updateOne(
            {
              _id: booking._id,
              pickers: {
                $elemMatch: {
                  pickerPhone: normalizedPhone,
                  pinAttempts: { $lt: 5 },
                },
              },
            },
            { $inc: { "pickers.$.pinAttempts": 1 } },
          ),
        ),
      ]);

      return res.status(400).json({
        success: false,
        message: "Mobile number or pickup PIN is incorrect.",
      });
    }

    // Never select a booking arbitrarily.
    if (totalMatches !== 1) {
      return res.status(409).json({
        success: false,
        message:
          "Multiple bookings match these details. Please use your personal pickup link.",
      });
    }

    // Customer self-collection.
    if (matchingCustomers.length === 1) {
      const booking = matchingCustomers[0];
      const sessionToken = randomBytes(32).toString("hex");
      const sessionTokenHash = hashPickerToken(sessionToken);
      const sessionExpiresAt = booking.endAt;

      const verifiedBooking = await Booking.findOneAndUpdate(
        {
          _id: booking._id,
          storeId: store._id,
          service: "Pick Me Later",
          status: "confirmed",
          customerPhone: normalizedPhone,
          pinExpiresAt: { $gt: now },
          pinAttempts: { $lt: 5 },
        },
        {
          $set: {
            customerVerifiedAt: now,
            customerSessionTokenHash: sessionTokenHash,
            customerSessionTokenExpiresAt: sessionExpiresAt,
          },
        },
        { new: true },
      ).select(
        "_id bookingReference customerName customerPhone items itemPhotos",
      );

      if (!verifiedBooking) {
        return res.status(409).json({
          success: false,
          message:
            "Customer verification could not be completed. Please try again.",
        });
      }

      return res.status(200).json({
        success: true,
        message: "Customer verified successfully.",
        data: {
          collectorType: "customer",
          bookingId: verifiedBooking._id,
          bookingReference: verifiedBooking.bookingReference,
          customerName: verifiedBooking.customerName,
          verifiedAt: now,
          sessionToken,
          sessionExpiresAt,
          items: verifiedBooking.items,
          itemPhotos: verifiedBooking.itemPhotos,
        },
      });
    }

    // Assigned-picker collection.
    const { booking, picker } = matchingPickers[0];
    const sessionToken = randomBytes(32).toString("hex");
    const sessionTokenHash = hashPickerToken(sessionToken);
    const sessionExpiresAt = booking.endAt;

    const verifiedBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        storeId: store._id,
        service: "Pick Me Later",
        status: "confirmed",
        assignPicker: true,
        pinExpiresAt: { $gt: now },
        pickers: {
          $elemMatch: {
            serialNumber: picker.serialNumber,
            pickerPhone: normalizedPhone,
            pinAttempts: { $lt: 5 },
          },
        },
      },
      {
        $set: {
          "pickers.$.verifiedAt": now,
          "pickers.$.sessionTokenHash": sessionTokenHash,
          "pickers.$.sessionTokenExpiresAt": sessionExpiresAt,
        },
      },
      { new: true },
    ).select("_id pickers items itemPhotos");

    if (!verifiedBooking) {
      return res.status(409).json({
        success: false,
        message:
          "Picker verification could not be completed. Please try again.",
      });
    }

    const verifiedPicker = verifiedBooking.pickers.find(
      (entry) => entry.serialNumber === picker.serialNumber,
    );

    return res.status(200).json({
      success: true,
      message: "Picker verified successfully.",
      data: {
        collectorType: "picker",
        bookingId: verifiedBooking._id,
        pickerName: verifiedPicker.pickerName,
        pickerSerialNumber: verifiedPicker.serialNumber,
        verifiedAt: verifiedPicker.verifiedAt,
        sessionToken,
        sessionExpiresAt: verifiedPicker.sessionTokenExpiresAt,
        items: verifiedBooking.items,
        itemPhotos: verifiedBooking.itemPhotos,
      },
    });
  } catch (error) {
    console.error(
      "[Pick Me Later] Store QR verification failed:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to verify pickup.",
    });
  }
};

// Resolve the Store linked to a Pick Me Later pickup link.
const resolvePickMeLaterPickup = async (req, res) => {
  try {
    const { token, bookingReference } = req.body;

    if (
      (typeof token !== "string" || !/^[a-fA-F0-9]{64}$/.test(token)) &&
      (typeof bookingReference !== "string" ||
        !/^NXP-[0-9]{8}$/.test(bookingReference.trim()))
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid pickup link.",
      });
    }

    if (token && bookingReference) {
      return res.status(400).json({
        success: false,
        message: "Provide only one pickup link identifier.",
      });
    }

    const now = new Date();

    const bookingQuery = {
      service: "Pick Me Later",
      status: "confirmed",
    };

    if (token) {
      bookingQuery.pickerTokenHash = hashPickerToken(token);
      bookingQuery.assignPicker = true;
      bookingQuery.pickerTokenExpiresAt = { $gt: now };
    } else {
      bookingQuery.bookingReference = bookingReference.trim();
    }

    const booking = await Booking.findOne(bookingQuery).select("storeId");

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Pickup link is invalid, expired, or booking is unavailable.",
      });
    }

    const store = await Store.findOne({
      _id: booking.storeId,
      isActive: true,
      services: "Pick Me Later",
    }).select(
      "storeCode name address addressLink contactNumber timings services weeklyTimings image images",
    );

    if (!store) {
      return res.status(404).json({
        success: false,
        message: "The Store is unavailable for Pick Me Later.",
      });
    }

    const currentDay = getLocalDateTime(new Date()).day;
    const todayTiming = store.weeklyTimings?.[currentDay];
    const isOpen = Boolean(todayTiming && !todayTiming.isClosed);

    return res.status(200).json({
      success: true,
      data: {
        store: {
          _id: store._id,
          storeCode: store.storeCode,
          name: store.name,
          address: store.address,
          addressLink: store.addressLink,
                    contactNumber: store.contactNumber,
          timings: store.timings,
          services: store.services,
          weeklyTimings: store.weeklyTimings,
          image: store.image,
          images: store.images,
          isOpen,
          currentDay,
        },
      },
    });
  } catch (error) {
    console.error(
      "[Pick Me Later] Pickup Store resolution failed:",
      error.message,
    );

    return res.status(500).json({
      success: false,
      message: "Unable to load pickup Store details.",
    });
  }
};

// Calculate the payable summary for the picker's current selection.
const getPickMeLaterCollectionSummary = async (req, res) => {
  try {
    const { itemIds } = req.body;
    const booking = req.pickerBooking;

    if (
      !Array.isArray(itemIds) ||
      itemIds.length > 20 ||
      itemIds.some(
        (id) => typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id),
      ) ||
      new Set(itemIds).size !== itemIds.length
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid item selection.",
      });
    }

    const selectedItems = booking.items.filter((item) =>
      itemIds.includes(item._id.toString()),
    );

    if (selectedItems.length !== itemIds.length) {
      return res.status(400).json({
        success: false,
        message: "One or more selected items do not belong to this booking.",
      });
    }

    if (selectedItems.some((item) => item.collectionStatus !== "available")) {
      return res.status(409).json({
        success: false,
        message: "One or more selected items are no longer available.",
      });
    }

    const itemCount = selectedItems.length;
    const amount = itemCount * 15;

    return res.status(200).json({
      success: true,
      data: {
        itemCount,
        pricePerBox: 15,
        amount,
        items: booking.items,
        bookingStatus: booking.status,
      },
    });
  } catch (error) {
    console.error("[Pick Me Later] Collection summary failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to calculate collection summary.",
    });
  }
};

// Collect selected Pick Me Later item types.
const collectPickMeLaterItems = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    const { bookingId } = req.params;
    const { itemIds } = req.body;

    if (
      !Array.isArray(itemIds) ||
      itemIds.length < 1 ||
      itemIds.length > 20 ||
      itemIds.some(
        (id) => typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id),
      ) ||
      new Set(itemIds).size !== itemIds.length
    ) {
      return res.status(400).json({
        success: false,
        message: "Select valid items for collection.",
      });
    }

    const now = new Date();
    const collectorType = req.collectorType;

    if (collectorType !== "picker" && collectorType !== "customer") {
      return res.status(401).json({
        success: false,
        message: "Invalid collection session.",
      });
    }

    const pickerSerialNumber =
      collectorType === "picker" ? req.picker.serialNumber : null;

    const customerPhone =
      collectorType === "customer" ? req.customerPhone : null;

    const sessionTokenHash =
      collectorType === "picker"
        ? req.picker.sessionTokenHash
        : req.pickerBooking.customerSessionTokenHash;

    let responseData = null;
    let collectionError = null;

    await session.withTransaction(async () => {
      const sessionFilter =
        collectorType === "picker"
          ? {
              pickers: {
                $elemMatch: {
                  serialNumber: pickerSerialNumber,
                  sessionTokenHash,
                  sessionTokenExpiresAt: { $gt: now },
                  verifiedAt: { $ne: null },
                },
              },
            }
          : {
              customerPhone,
              customerSessionTokenHash: sessionTokenHash,
              customerSessionTokenExpiresAt: { $gt: now },
              customerVerifiedAt: { $ne: null },
            };

      const booking = await Booking.findOne({
        _id: bookingId,
        service: "Pick Me Later",
        status: "confirmed",
        ...sessionFilter,
      }).session(session);

      if (!booking) {
        collectionError = {
          status: 401,
          message: "Collection session is invalid or expired.",
        };
        return;
      }

      const selectedItems = booking.items.filter((item) =>
        itemIds.includes(item._id.toString()),
      );

      if (selectedItems.length !== itemIds.length) {
        collectionError = {
          status: 400,
          message: "One or more selected items do not belong to this booking.",
        };
        return;
      }

      if (selectedItems.some((item) => item.collectionStatus !== "available")) {
        collectionError = {
          status: 409,
          message: "One or more selected items have already been collected.",
        };
        return;
      }

      // Backend owns the collection price: ₹15 per item type, not per quantity.
      const itemCount = selectedItems.length;
      const amount = itemCount * 15;

      for (const item of selectedItems) {
        item.collectionStatus = "collected";
        item.collectedByPickerSerialNumber = pickerSerialNumber;
        item.collectedByCustomerPhone = customerPhone;
        item.collectedAt = now;
      }

      booking.collections.push({
        collectorType,
        pickerSerialNumber,
        customerPhone,
        itemIds: selectedItems.map((item) => item._id),
        itemCount,
        amount,
        collectedAt: now,
      });

      const allItemsCollected = booking.items.every(
        (item) => item.collectionStatus === "collected",
      );

      if (allItemsCollected) {
        booking.status = "completed";
      }

      await booking.save({ session });

      responseData = {
        bookingId: booking._id,
        collectorType,
        pickerSerialNumber,
        customerPhone,
        collectedItems: selectedItems.map((item) => ({
          id: item._id,
          name: item.name,
          collectionStatus: item.collectionStatus,
        })),
        itemCount,
        amount,
        remainingItems: booking.items.filter(
          (item) => item.collectionStatus === "available",
        ).length,
        bookingStatus: booking.status,
        collectedAt: now,
      };
    });

    if (collectionError) {
      return res.status(collectionError.status).json({
        success: false,
        message: collectionError.message,
      });
    }

    let completedBooking = null;

    // Notify the Shop Owner only when every item has been collected.
    if (responseData?.bookingStatus === "completed") {
      completedBooking = await Booking.findById(bookingId)
        .select("storeId service status customerName itemPhotos")
        .lean();

      if (completedBooking) {
        try {
          await createStoreNotification(
            "booking_completed",
            completedBooking,
            completedBooking.customerName,
          );
        } catch (notificationError) {
          console.error(
            "[Pick Me Later] Booking completion notification failed:",
            notificationError.message,
          );
        }
      }
    }

    return res.status(200).json({
      success: true,
      message: "Selected items collected successfully.",
      data: responseData,
    });
  } catch (error) {
    console.error("[Pick Me Later] Item collection failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to collect selected items.",
    });
  } finally {
    await session.endSession();
  }
};

// Create a Pick Me Later booking for the authenticated Shop Owner.
const createShopOwnerPickMeLaterBooking = (req, res) => {
  req.body = {
    ...req.body,
    storeId: req.store._id.toString(),
  };

  return createPickMeLaterBooking(req, res);
};

module.exports = {
  createPhoneChargingBooking,
  createShopOwnerPhoneChargingBooking,
  getShopOwnerBookings,
  updatePhoneChargingBookingStatus,
  getPhoneChargingAvailability,
  getCustomerBookings,
  createPickMeLaterBooking,
  getPickMeLaterAvailability,
  cancelCustomerBooking,
  verifyPickMeLaterPicker,
  resolvePickMeLaterPickup,
  verifyPickMeLaterPickerByStore,
  verifyPickMeLaterCustomer,
  getPickMeLaterCollectionSummary,
  collectPickMeLaterItems,
  getSuperAdminStoreBookings,
  createShopOwnerPickMeLaterBooking,
};
