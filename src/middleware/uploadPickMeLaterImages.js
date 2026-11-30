const multer = require("multer");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 3,
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

    if (!allowedTypes.includes(file.mimetype)) {
      return cb(new Error("Only JPEG, PNG, and WEBP images are allowed."));
    }

    cb(null, true);
  },
});

const uploadPickMeLaterImages = (req, res, next) => {
  upload.array("itemPhotos", 3)(req, res, (error) => {
    if (error) {
      return res.status(400).json({
        success: false,
        message:
          error.code === "LIMIT_FILE_SIZE"
            ? "Each photo must be 5MB or smaller."
            : error.message,
      });
    }

    next();
  });
};

module.exports = uploadPickMeLaterImages;