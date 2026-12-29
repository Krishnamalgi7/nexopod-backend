
const multer = require("multer");

const upload = multer({
  storage: multer.memoryStorage(),

  limits: {
    files: 3,
    fileSize: 5 * 1024 * 1024, // 5 MB per image
  },

  fileFilter: (req, file, callback) => {
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      return callback(
        new Error("Only JPEG, PNG and WEBP images are allowed."),
      );
    }

    callback(null, true);
  },
});

// Verify the actual file signature.
const detectImageType = (buffer) => {
  // JPEG
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }

  // PNG
  if (
    buffer.length >= 8 &&
    buffer
      .subarray(0, 8)
      .equals(
        Buffer.from([
          0x89, 0x50, 0x4e, 0x47,
          0x0d, 0x0a, 0x1a, 0x0a,
        ]),
      )
  ) {
    return "image/png";
  }

  // WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }

  return null;
};

const validateSupportImages = (req, res, next) => {
  for (const file of req.files || []) {
    const detectedType = detectImageType(file.buffer);

    if (!detectedType || detectedType !== file.mimetype) {
      return res.status(400).json({
        success: false,
        message: "One or more uploaded files are not valid images.",
      });
    }
  }

  next();
};

const uploadSupportImages = (req, res, next) => {
  upload.array("images", 3)(req, res, (error) => {
    if (error) {
      return res.status(400).json({
        success: false,
        message:
          error.code === "LIMIT_FILE_SIZE"
            ? "Each image must be 5MB or smaller."
            : error.code === "LIMIT_FILE_COUNT"
              ? "A maximum of 3 images is allowed."
              : error.message,
      });
    }

    validateSupportImages(req, res, next);
  });
};

module.exports = uploadSupportImages;
