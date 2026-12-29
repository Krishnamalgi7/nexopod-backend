
const mongoose = require("mongoose");
const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");

const SupportRequest = require("../models/SupportRequest");
const { compressAndSaveImage } = require("../utils/imageUtils");

const supportUploadRoot = path.resolve("uploads/support");

// Calculate date ranges using the Asia/Kolkata timezone.
const getSupportDateRange = (dateFilter, selectedDate) => {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const now = new Date();

  if (dateFilter === "all") {
    return { dateRangeStart: null, dateRangeEnd: null };
  }

  if (dateFilter === "last7days") {
    return {
      dateRangeStart: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      dateRangeEnd: now,
    };
  }

  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const currentYear = istNow.getUTCFullYear();
  const currentMonth = istNow.getUTCMonth() + 1;
  const currentDay = istNow.getUTCDate();

  let year;
  let month = 1;
  let day = 1;

  if (dateFilter === "today") {
    [year, month, day] = (
      selectedDate ||
      `${currentYear}-${String(currentMonth).padStart(2, "0")}-${String(currentDay).padStart(2, "0")}`
    ).split("-").map(Number);
  } else if (dateFilter === "month") {
    [year, month] = (
      selectedDate ||
      `${currentYear}-${String(currentMonth).padStart(2, "0")}`
    ).split("-").map(Number);
  } else {
    year = Number(selectedDate || currentYear);
  }

  const validDate =
    year >= 1000 &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= new Date(Date.UTC(year, month, 0)).getUTCDate();

  if (!validDate) {
    return { error: "Invalid calendar date selected." };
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

  return {
    dateRangeStart: new Date(startUtc - IST_OFFSET_MS),
    dateRangeEnd: new Date(endUtc - IST_OFFSET_MS),
  };
};

// Submit a Support request from the public Customer home page.
const createSupportRequest = async (req, res) => {
  let requestFolderPath = null;
  let requestCreated = false;

  try {
    const { name, phone, email, description } = req.body;

    if (
      typeof name !== "string" ||
      name.trim().length < 2 ||
      name.trim().length > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Name must contain between 2 and 100 characters.",
      });
    }

    if (
      typeof phone !== "string" ||
      !/^[0-9]{10}$/.test(phone.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid 10-digit phone number.",
      });
    }

    if (
      typeof email !== "string" ||
      email.trim().length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid email address.",
      });
    }

    if (
      typeof description !== "string" ||
      description.trim().length < 10 ||
      description.trim().length > 3000
    ) {
      return res.status(400).json({
        success: false,
        message: "Description must contain between 10 and 3000 characters.",
      });
    }

    const uploadedFiles = req.files || [];

    if (uploadedFiles.length > 3) {
      return res.status(400).json({
        success: false,
        message: "A maximum of 3 images is allowed.",
      });
    }

    const images = [];

    if (uploadedFiles.length > 0) {
      const folderName = randomUUID();

      requestFolderPath = path.join(supportUploadRoot, folderName);

      await fs.mkdir(requestFolderPath, { recursive: true });

      for (const file of uploadedFiles) {
        const fileName = `${randomUUID()}.webp`;
        const destination = path.join(requestFolderPath, fileName);

        await compressAndSaveImage(file, destination);

        images.push({
          type: "upload",
          path: `/uploads/support/${folderName}/${fileName}`,
        });
      }
    }

    const supportRequest = await SupportRequest.create({
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim().toLowerCase(),
      description: description.trim(),
      images,
    });

    requestCreated = true;

    return res.status(201).json({
      success: true,
      message: "Your Support request has been submitted successfully.",
      data: {
        id: supportRequest._id,
        createdAt: supportRequest.createdAt,
      },
    });
  } catch (error) {
    if (requestFolderPath && !requestCreated) {
      await fs.rm(requestFolderPath, {
        recursive: true,
        force: true,
      }).catch((cleanupError) => {
        console.error(
          "[Support] Image cleanup failed:",
          cleanupError.message,
        );
      });
    }

    if (error.name === "ValidationError") {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error("[Support] Request submission failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to submit your Support request. Please try again.",
    });
  }
};

// Get cursor-paginated Support requests for Super Admin.
const getSupportRequests = async (req, res) => {
  try {
    const limit = Number(req.query.limit || 20);
    const cursor = req.query.cursor;
    const dateFilter = req.query.dateFilter || "all";
    const selectedDate = req.query.date;

    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({
        success: false,
        message: "Invalid pagination parameters.",
      });
    }

    if (!["all", "today", "last7days", "month", "year"].includes(dateFilter)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Support request date filter.",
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
      (
        typeof selectedDate !== "string" ||
        !dateFormats[dateFilter].test(selectedDate)
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid selected Support request date.",
      });
    }

    const dateRange = getSupportDateRange(dateFilter, selectedDate);

    if (dateRange.error) {
      return res.status(400).json({
        success: false,
        message: dateRange.error,
      });
    }

    
    // Build the base query using the selected date filter.
    const baseQuery = {};

    if (dateFilter !== "all") {
      baseQuery.createdAt = {
        $gte: dateRange.dateRangeStart,
        $lt: dateRange.dateRangeEnd,
      };
    }

    // Search Support requests directly in MongoDB.
    const search =
      typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";

    if (search.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Search term cannot exceed 100 characters.",
      });
    }

    if (search) {
      const escapedSearch = search.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      );

      const searchRegex = new RegExp(escapedSearch, "i");

      baseQuery.$or = [
        { name: searchRegex },
        { phone: searchRegex },
        { email: searchRegex },
      ];
    }

    // Apply cursor pagination after search and date filtering.
    const query = { ...baseQuery };


    if (cursor !== undefined) {
      if (typeof cursor !== "string") {
        return res.status(400).json({
          success: false,
          message: "Invalid Support request cursor.",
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
          message: "Invalid Support request cursor.",
        });
      }

      const cursorDate = new Date(cursorParts[0]);
      const cursorId = new mongoose.Types.ObjectId(cursorParts[1]);

      query.$and = [
        {
          $or: [
            { createdAt: { $lt: cursorDate } },
            {
              createdAt: cursorDate,
              _id: { $lt: cursorId },
            },
          ],
        },
      ];
    }

    const [fetchedRequests, totalRequests] = await Promise.all([
      SupportRequest.find(query)
        .select("name phone email description images createdAt")
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean(),

      SupportRequest.countDocuments(baseQuery),
    ]);

    const hasNextPage = fetchedRequests.length > limit;
    const requests = fetchedRequests.slice(0, limit);

    const lastRequest = requests[requests.length - 1];

    const nextCursor =
      hasNextPage && lastRequest
        ? `${lastRequest.createdAt.toISOString()}|${lastRequest._id}`
        : null;

    return res.status(200).json({
      success: true,
      message: "Support requests fetched successfully.",
      
      data: {
        requests,
        totalRequests,
        pagination: {
          totalRequests,
          limit,
          hasNextPage,
          nextCursor,
          dateFilter,
        },
      },

    });
  } catch (error) {
    console.error("[Support] Request list fetch failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch Support requests.",
    });
  }
};

// Get one Support request for Super Admin.
const getSupportRequestById = async (req, res) => {
  try {
    const { requestId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(requestId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Support request ID.",
      });
    }

    const supportRequest = await SupportRequest.findById(requestId).lean();

    if (!supportRequest) {
      return res.status(404).json({
        success: false,
        message: "Support request not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Support request fetched successfully.",
      data: supportRequest,
    });
  } catch (error) {
    console.error("[Support] Request detail fetch failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch Support request.",
    });
  }
};

module.exports = {
  createSupportRequest,
  getSupportRequests,
  getSupportRequestById,
};
