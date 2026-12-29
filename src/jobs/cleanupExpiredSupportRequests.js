
const fs = require("fs/promises");
const path = require("path");

const SupportRequest = require("../models/SupportRequest");

const {
  SUPPORT_FEATURE_ENABLED,
  SUPPORT_RETENTION_POLICY,
  SUPPORT_RETENTION_DAYS,
} = require("../config/support");

let isRunning = false;

const cleanupExpiredSupportRequests = async () => {
  if (
    isRunning ||
    !SUPPORT_FEATURE_ENABLED ||
    SUPPORT_RETENTION_POLICY === "NEVER"
  ) {
    return;
  }

  const retentionDays = SUPPORT_RETENTION_DAYS[SUPPORT_RETENTION_POLICY];

  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    console.error("[Support] Invalid retention policy.");
    return;
  }

  isRunning = true;

  try {
    const cutoffDate = new Date(
      Date.now() - retentionDays * 24 * 60 * 60 * 1000,
    );

    const expiredRequests = SupportRequest.find({
      createdAt: { $lte: cutoffDate },
    }).cursor();

    let deletedCount = 0;

    for await (const request of expiredRequests) {
      try {
        // Delete the uploaded images before deleting the database record.
        for (const image of request.images || []) {
          if (!image.path || !image.path.startsWith("/uploads/support/")) {
            continue;
          }

          const filePath = path.resolve(
            "uploads",
            image.path.replace(/^\/uploads\//, ""),
          );

          const supportRoot = path.resolve("uploads/support");

          // Prevent paths outside the Support upload directory.
          if (!filePath.startsWith(`${supportRoot}${path.sep}`)) {
            continue;
          }

          await fs.unlink(filePath).catch((error) => {
            if (error.code !== "ENOENT") {
              throw error;
            }
          });
        }

        await SupportRequest.deleteOne({ _id: request._id });
        deletedCount += 1;
      } catch (error) {
        console.error(
          `[Support] Cleanup failed for request ${request._id}:`,
          error.message,
        );
      }
    }

    if (deletedCount > 0) {
      console.log(
        `[Support] Automatically deleted ${deletedCount} expired request(s) and their images.`,
      );
    }
  } catch (error) {
    console.error("[Support] Automatic cleanup failed:", error.message);
  } finally {
    isRunning = false;
  }
};

const startSupportCleanupJob = () => {
  if (!SUPPORT_FEATURE_ENABLED || SUPPORT_RETENTION_POLICY === "NEVER") {
    console.log("[Support] Automatic cleanup is disabled.");
    return null;
  }

  // Run once immediately when the server starts.
  cleanupExpiredSupportRequests();

  // Check for expired requests every 24 hours.
  return setInterval(cleanupExpiredSupportRequests, 24 * 60 * 60 * 1000);
};

module.exports = { startSupportCleanupJob };
