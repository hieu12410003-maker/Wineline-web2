const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const { verifyImageMagicBytes } = require("../utils/validators");

const PRIVATE_BILLS_DIR = path.join(__dirname, "..", "..", "private_uploads", "bills");
const PRODUCT_IMAGES_DIR = path.join(__dirname, "..", "..", "public", "images", "products");

fs.mkdirSync(PRIVATE_BILLS_DIR, { recursive: true });
fs.mkdirSync(PRODUCT_IMAGES_DIR, { recursive: true });

const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const EXT_MAP = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp"
};

function createImageFilter(label) {
  return (_req, file, cb) => {
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      return cb(new Error(`Chỉ chấp nhận ảnh ${label} định dạng JPG, PNG hoặc WEBP (≤ 5MB).`));
    }
    cb(null, true);
  };
}

const billStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, PRIVATE_BILLS_DIR),
  filename: (_req, file, cb) => {
    const ext = EXT_MAP[file.mimetype] || ".jpg";
    const rnd = crypto.randomBytes(8).toString("hex");
    cb(null, `bill_${Date.now()}_${rnd}${ext}`);
  }
});

const productImageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, PRODUCT_IMAGES_DIR),
  filename: (_req, file, cb) => {
    const ext = EXT_MAP[file.mimetype] || ".jpg";
    const rnd = crypto.randomBytes(6).toString("hex");
    cb(null, `prod_${Date.now()}_${rnd}${ext}`);
  }
});

const uploadReceipt = multer({
  storage: billStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: createImageFilter("biên lai")
});

const uploadProductImage = multer({
  storage: productImageStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: createImageFilter("sản phẩm")
});

/**
 * Middleware verifying real file magic bytes after Multer saves the file.
 * Deletes spoofed files immediately.
 */
function validateUploadedImage(req, res, next) {
  if (!req.file) return next();
  if (!verifyImageMagicBytes(req.file.path)) {
    try { fs.unlinkSync(req.file.path); } catch {}
    return res.status(400).json({
      error: "Tệp tải lên không phải là ảnh JPG, PNG hoặc WEBP hợp lệ (sai chữ ký tệp)."
    });
  }
  next();
}

module.exports = {
  PRIVATE_BILLS_DIR,
  PRODUCT_IMAGES_DIR,
  uploadReceipt,
  uploadProductImage,
  validateUploadedImage
};
