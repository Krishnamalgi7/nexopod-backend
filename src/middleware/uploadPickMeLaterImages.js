const multer = require("multer");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 20,
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

    if (!allowedTypes.includes(file.mimetype)) {
      return cb(new Error("Only JPEG, PNG, and WEBP images are allowed."));
    }

    cb(null, true);
  },
});

// Verify the actual image signature.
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
    buffer.subarray(0, 8).equals(
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47,
        0x0d, 0x0a, 0x1a, 0x0a,
      ])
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

const validateImageFiles = (req, res, next) => {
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

const uploadPickMeLaterImages = (req, res, next) => {
  upload.array("itemPhotos", 20)(req, res, (error) => {
    if (error) {
      return res.status(400).json({
        success: false,
        message:
          error.code === "LIMIT_FILE_SIZE"
            ? "Each photo must be 5MB or smaller."
            : error.message,
      });
    }

    validateImageFiles(req, res, next);
  });
};

module.exports = uploadPickMeLaterImages;