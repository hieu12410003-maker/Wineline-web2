const fs = require("fs");

const FREE_SHIPPING_THRESHOLD = 2000000;
const STANDARD_SHIPPING_FEE = 45000;
const MAX_PER_VARIANT = 12;
const VIP_AUTO_SPEND_THRESHOLD = 30000000;

const TIER_DISCOUNT = { standard: 0, vip: 8, vvip: 15 };
const PLAN_PRICES = { vip: 5000000, vvip: 20000000 };

const VOUCHERS = {
  WINELINE10: {
    code: "WINELINE10",
    type: "percent",
    value: 10,
    maxDiscount: 500000,
    minOrder: 2000000,
    onePerAccount: true
  },
  GIFT200: {
    code: "GIFT200",
    type: "fixed",
    value: 200000,
    maxDiscount: 200000,
    minOrder: 3000000,
    onePerAccount: false
  }
};

function normalizePhone(raw) {
  let s = String(raw || "").replace(/[\s.\-()]/g, "");
  if (s.startsWith("+84")) s = "0" + s.slice(3);
  else if (s.startsWith("84") && s.length === 11) s = "0" + s.slice(2);
  return s;
}

function isValidVNPhone(phone) {
  return /^(03|05|07|08|09)\d{8}$/.test(phone);
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim().toLowerCase());
}

function isValidName(raw) {
  const name = String(raw || "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) return false;
  if (/[0-9!@#$%^&*()_+=\[\]{};:"\\|,<>/?~`]/.test(name)) return false;
  return true;
}

function isValidPassword(pw) {
  const s = String(pw || "");
  return s.length >= 8 && /[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s);
}

function validateDob18Plus(isoStr) {
  if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) {
    return { ok: false, error: "Ngày sinh không hợp lệ (YYYY-MM-DD)." };
  }
  const [y, m, d] = isoStr.split("-").map(Number);
  const dob = new Date(y, m - 1, d);
  if (dob.getFullYear() !== y || dob.getMonth() !== m - 1 || dob.getDate() !== d) {
    return { ok: false, error: "Ngày sinh không tồn tại trên lịch." };
  }
  const now = new Date();
  if (dob > now) return { ok: false, error: "Ngày sinh không được ở tương lai." };
  let age = now.getFullYear() - y;
  const mDiff = now.getMonth() - (m - 1);
  if (mDiff < 0 || (mDiff === 0 && now.getDate() < d)) age--;
  if (age > 120) return { ok: false, error: "Năm sinh không hợp lệ." };
  if (age < 18) return { ok: false, error: "Người dùng phải đủ 18 tuổi trở lên." };
  return { ok: true, age };
}

function computeShippingFee(subtotal, tier) {
  if (subtotal <= 0) return 0;
  if (tier === "vip" || tier === "vvip") return 0;
  return subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : STANDARD_SHIPPING_FEE;
}

/**
 * Inspect first 12 bytes (magic bytes) to verify genuine JPEG, PNG, or WEBP image.
 */
function verifyImageMagicBytes(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    if (bytesRead < 12) return false;

    // JPEG: FF D8 FF
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    const isPng =
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    // WEBP: RIFF....WEBP
    const isWebp =
      buf.slice(0, 4).toString("ascii") === "RIFF" &&
      buf.slice(8, 12).toString("ascii") === "WEBP";

    return isJpeg || isPng || isWebp;
  } catch {
    return false;
  }
}

module.exports = {
  FREE_SHIPPING_THRESHOLD,
  STANDARD_SHIPPING_FEE,
  MAX_PER_VARIANT,
  VIP_AUTO_SPEND_THRESHOLD,
  TIER_DISCOUNT,
  PLAN_PRICES,
  VOUCHERS,
  normalizePhone,
  isValidVNPhone,
  isValidEmail,
  isValidName,
  isValidPassword,
  validateDob18Plus,
  computeShippingFee,
  verifyImageMagicBytes
};
