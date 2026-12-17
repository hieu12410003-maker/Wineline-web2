const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const { get, all, runNoSave, transaction } = require("../db");
const { requireAuth } = require("../middleware/auth");
const { uploadReceipt, validateUploadedImage } = require("../middleware/upload");
const {
  MAX_PER_VARIANT,
  TIER_DISCOUNT,
  VOUCHERS,
  normalizePhone,
  isValidVNPhone,
  isValidName,
  computeShippingFee
} = require("../utils/validators");

const router = express.Router();

router.get("/my", requireAuth, (req, res) => {
  const orders = all("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC", [req.user.id]).map(o => ({
    ...o,
    items: all("SELECT * FROM order_items WHERE order_code = ?", [o.code])
  }));
  res.json({ orders });
});

router.post("/", uploadReceipt.single("bill"), validateUploadedImage, (req, res) => {
  const cleanupBill = () => {
    if (req.file && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
  };

  try {
    const user = req.user;
    const recipient = String(req.body.name || "").trim().replace(/\s+/g, " ");
    const phone = user ? user.phone : normalizePhone(req.body.phone);
    const address = String(req.body.address || "").trim();
    const payMethod = String(req.body.payMethod || "BANK").toUpperCase();
    const voucherCode = String(req.body.voucher || "").trim().toUpperCase() || null;

    let items = [];
    try {
      items = JSON.parse(req.body.items || "[]");
    } catch {
      cleanupBill();
      return res.status(400).json({ error: "Danh sách sản phẩm không hợp lệ." });
    }

    if (!isValidName(recipient)) {
      cleanupBill();
      return res.status(400).json({ error: "Tên người nhận phải từ 2–60 ký tự và không chứa số/ký tự đặc biệt." });
    }
    if (!isValidVNPhone(phone)) {
      cleanupBill();
      return res.status(400).json({ error: "Số điện thoại nhận hàng Việt Nam phải gồm 10 chữ số." });
    }
    if (address.length < 10) {
      cleanupBill();
      return res.status(400).json({ error: "Địa chỉ giao hàng phải tối thiểu 10 ký tự." });
    }
    if (!["BANK", "COD"].includes(payMethod)) {
      cleanupBill();
      return res.status(400).json({ error: "Phương thức thanh toán không hợp lệ." });
    }
    if (!Array.isArray(items) || !items.length) {
      cleanupBill();
      return res.status(400).json({ error: "Giỏ hàng trống." });
    }
    if (payMethod === "BANK" && !req.file) {
      return res.status(400).json({ error: "Vui lòng tải lên ảnh biên lai chuyển khoản." });
    }
    if (payMethod === "COD" && req.file) {
      cleanupBill();
    }

    const order = transaction(() => {
      let subtotal = 0;
      const resolvedItems = [];
      const seenVids = new Set();

      for (const line of items) {
        const vid = String(line.vid || "");
        if (!vid || seenVids.has(vid)) {
          throw new Error("Dữ liệu phiên bản sản phẩm bị trùng lặp hoặc không hợp lệ.");
        }
        seenVids.add(vid);

        const qty = Number(line.quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > MAX_PER_VARIANT) {
          throw new Error(`Số lượng mỗi niên vụ phải từ 1 đến ${MAX_PER_VARIANT} chai.`);
        }
        const v = get("SELECT * FROM product_variants WHERE vid = ?", [vid]);
        const p = v ? get("SELECT * FROM products WHERE id = ?", [v.product_id]) : null;
        if (!v || !p || v.stock < qty) {
          throw new Error(`Sản phẩm "${p?.name || vid}" không đủ tồn kho.`);
        }
        subtotal += v.price * qty;
        resolvedItems.push({
          productId: p.id,
          vid: v.vid,
          name: p.name,
          variantLabel: v.label,
          price: v.price,
          quantity: qty
        });
      }

      const tier = user && user.role === "customer" ? user.tier : "standard";
      const tierDiscount = Math.round(subtotal * (TIER_DISCOUNT[tier] || 0) / 100);

      let voucherDiscount = 0;
      if (voucherCode) {
        const vRule = VOUCHERS[voucherCode];
        if (!vRule) throw new Error(`Mã giảm giá ${voucherCode} không tồn tại.`);
        if (subtotal < vRule.minOrder) {
          throw new Error(`Mã ${voucherCode} yêu cầu đơn tối thiểu ${vRule.minOrder.toLocaleString("vi-VN")}₫.`);
        }
        if (vRule.onePerAccount) {
          if (!user) {
            throw new Error(`Mã ${voucherCode} chỉ áp dụng cho khách hàng đã đăng nhập (1 lần/tài khoản).`);
          }
          const used = get(
            "SELECT 1 FROM user_used_vouchers WHERE user_id = ? AND voucher_code = ?",
            [user.id, voucherCode]
          );
          if (used) throw new Error(`Tài khoản của bạn đã sử dụng mã ${voucherCode}.`);
          runNoSave("INSERT INTO user_used_vouchers VALUES (?, ?)", [user.id, voucherCode]);
        }
        voucherDiscount = vRule.type === "percent"
          ? Math.min(vRule.maxDiscount, Math.round(subtotal * vRule.value / 100))
          : vRule.value;
      }

      const shippingFee = computeShippingFee(subtotal, tier);
      const wineTotal = Math.max(0, subtotal - tierDiscount - voucherDiscount);
      const total = wineTotal + shippingFee;
      const code = "WL-" + crypto.randomBytes(3).toString("hex").toUpperCase();
      const billUrl = payMethod === "BANK" && req.file ? `/api/bills/${req.file.filename}` : null;
      const billName = payMethod === "BANK" && req.file ? req.file.originalname : null;
      const now = new Date().toISOString();

      runNoSave(
        `INSERT INTO orders (code, user_id, recipient, phone, address, pay_method, subtotal, tier_discount, discount, shipping_fee, total, voucher, bill_name, bill_url, status, restocked, spent_counted, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Chờ xác nhận', 0, 0, ?)`,
        [code, user ? user.id : null, recipient, phone, address, payMethod, subtotal, tierDiscount, voucherDiscount, shippingFee, total, voucherCode, billName, billUrl, now]
      );

      for (const it of resolvedItems) {
        runNoSave("UPDATE product_variants SET stock = stock - ? WHERE vid = ?", [it.quantity, it.vid]);
        runNoSave(
          `INSERT INTO order_items (order_code, product_id, vid, name, variant_label, price, quantity)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [code, it.productId, it.vid, it.name, it.variantLabel, it.price, it.quantity]
        );
      }

      if (user) {
        runNoSave("UPDATE users SET address = ? WHERE id = ?", [address, user.id]);
      }

      return { code, status: "Chờ xác nhận", shippingFee, total, items: resolvedItems };
    });

    res.status(201).json({ order });
  } catch (err) {
    cleanupBill();
    res.status(400).json({ error: err.message });
  }
});

router.post("/:code/cancel", requireAuth, (req, res) => {
  try {
    const ord = get("SELECT * FROM orders WHERE code = ? AND user_id = ?", [req.params.code, req.user.id]);
    if (!ord) return res.status(404).json({ error: "Không tìm thấy đơn hàng." });
    if (ord.status !== "Chờ xác nhận" || ord.restocked) {
      return res.status(400).json({ error: "Chỉ có thể hủy đơn ở trạng thái Chờ xác nhận." });
    }
    transaction(() => {
      const items = all("SELECT * FROM order_items WHERE order_code = ?", [ord.code]);
      for (const it of items) {
        runNoSave("UPDATE product_variants SET stock = stock + ? WHERE vid = ?", [it.quantity, it.vid]);
      }
      runNoSave("UPDATE orders SET status = 'Đã hủy', restocked = 1 WHERE code = ?", [ord.code]);
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
