const crypto = require("crypto");
const express = require("express");
const { get, all, run, runNoSave, transaction, logAudit } = require("../db");
const { requireAuth, requireAdmin } = require("../middleware/auth");
const { uploadProductImage, validateUploadedImage } = require("../middleware/upload");
const { VIP_AUTO_SPEND_THRESHOLD } = require("../utils/validators");

const router = express.Router();
router.use(requireAuth, requireAdmin);

const ALLOWED_TRANSITIONS = {
  "Chờ xác nhận": ["Đã xác nhận", "Đang giao", "Đã giao", "Đã hủy"],
  "Đã xác nhận": ["Đang giao", "Đã giao", "Đã hủy"],
  "Đang giao": ["Đã giao", "Đã hủy"],
  "Đã giao": [],
  "Đã hủy": []
};

router.get("/dashboard", (_req, res) => {
  const orders = all("SELECT * FROM orders ORDER BY created_at DESC").map(o => ({
    ...o,
    items: all("SELECT * FROM order_items WHERE order_code = ?", [o.code])
  }));
  const memberships = all(`
    SELECT m.*, u.full_name AS user_name, u.phone AS user_phone
    FROM membership_upgrades m LEFT JOIN users u ON m.user_id = u.id
    ORDER BY m.created_at DESC
  `);
  const users = all("SELECT id, role, tier, total_wine_spent, full_name, email, phone, dob, address, created_at FROM users ORDER BY created_at DESC");
  const tickets = all("SELECT * FROM support_tickets ORDER BY created_at DESC");
  const auditLogs = all("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 50");

  res.json({ orders, memberships, users, tickets, auditLogs });
});

router.patch("/orders/:code/status", (req, res) => {
  const nextStatus = String(req.body.status || "");
  const allowed = ["Chờ xác nhận", "Đã xác nhận", "Đang giao", "Đã giao", "Đã hủy"];
  if (!allowed.includes(nextStatus)) {
    return res.status(400).json({ error: "Trạng thái không hợp lệ." });
  }

  const ord = get("SELECT * FROM orders WHERE code = ?", [req.params.code]);
  if (!ord) return res.status(404).json({ error: "Không tìm thấy đơn hàng." });
  if (ord.status === nextStatus) return res.json({ ok: true, autoUpgradedToVip: false });

  const validNext = ALLOWED_TRANSITIONS[ord.status] || [];
  if (!validNext.includes(nextStatus)) {
    return res.status(400).json({
      error: `Không thể chuyển trạng thái đơn từ "${ord.status}" sang "${nextStatus}".`
    });
  }

  let autoUpgradedToVip = false;

  transaction(() => {
    if (nextStatus === "Đã hủy" && !ord.restocked) {
      const items = all("SELECT * FROM order_items WHERE order_code = ?", [ord.code]);
      for (const it of items) {
        runNoSave("UPDATE product_variants SET stock = stock + ? WHERE vid = ?", [it.quantity, it.vid]);
      }
      runNoSave("UPDATE orders SET restocked = 1 WHERE code = ?", [ord.code]);
    }

    if (nextStatus === "Đã giao" && ord.user_id && !ord.spent_counted) {
      runNoSave("UPDATE orders SET spent_counted = 1 WHERE code = ?", [ord.code]);
      const buyer = get("SELECT * FROM users WHERE id = ?", [ord.user_id]);
      if (buyer && buyer.role === "customer") {
        // Wine spend excludes shipping fee
        const wineSpend = Math.max(0, (ord.total || 0) - (ord.shipping_fee || 0));
        const nextSpent = (buyer.total_wine_spent || 0) + wineSpend;
        runNoSave("UPDATE users SET total_wine_spent = ? WHERE id = ?", [nextSpent, buyer.id]);
        // Only auto-upgrade standard -> vip; never auto-upgrade to vvip
        if (buyer.tier === "standard" && nextSpent >= VIP_AUTO_SPEND_THRESHOLD) {
          runNoSave("UPDATE users SET tier = 'vip' WHERE id = ?", [buyer.id]);
          autoUpgradedToVip = true;
        }
      }
    }

    runNoSave("UPDATE orders SET status = ? WHERE code = ?", [nextStatus, ord.code]);
  });

  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "UPDATE_ORDER_STATUS",
    target: ord.code,
    details: `${ord.status} -> ${nextStatus}${autoUpgradedToVip ? " (AUTO_VIP)" : ""}`,
    ip: req.ip
  });

  res.json({ ok: true, autoUpgradedToVip });
});

router.patch("/memberships/:id", (req, res) => {
  const decision = String(req.body.decision || "");
  if (!["approved", "rejected"].includes(decision)) {
    return res.status(400).json({ error: "Quyết định không hợp lệ." });
  }

  const reqRow = get("SELECT * FROM membership_upgrades WHERE id = ?", [req.params.id]);
  if (!reqRow || reqRow.status !== "pending") {
    return res.status(400).json({ error: "Yêu cầu không tồn tại hoặc đã xử lý." });
  }

  transaction(() => {
    runNoSave(
      "UPDATE membership_upgrades SET status = ?, reviewed_by = ? WHERE id = ?",
      [decision, req.user.id, reqRow.id]
    );
    if (decision === "approved") {
      runNoSave("UPDATE users SET tier = ? WHERE id = ?", [reqRow.target_tier, reqRow.user_id]);
    }
  });

  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: decision === "approved" ? "APPROVE_MEMBERSHIP" : "REJECT_MEMBERSHIP",
    target: reqRow.id,
    details: `user=${reqRow.user_id}, tier=${reqRow.target_tier}`,
    ip: req.ip
  });

  res.json({ ok: true });
});

/* ---------------- PRODUCT & VARIANT CRUD ---------------- */

router.post("/products", uploadProductImage.single("imageFile"), validateUploadedImage, (req, res) => {
  const name = String(req.body.name || "").trim();
  const producer = String(req.body.producer || "").trim();
  const type = String(req.body.type || "Vang đỏ").trim();
  const grape = String(req.body.grape || "Tuyển chọn").trim();
  const country = String(req.body.country || "Pháp").trim();
  const region = String(req.body.region || country).trim();
  const abv = Number(req.body.abv || 13.5);
  const size = parseInt(req.body.size || 750, 10);
  const temperature = String(req.body.temperature || "16–18°C").trim();
  const pairing = String(req.body.pairing || "Thịt đỏ, phô mai").trim();
  const story = String(req.body.story || "Tuyển chọn trực tiếp từ hầm rượu Wineline.").trim();
  const featured = req.body.featured === "true" || req.body.featured === true ? 1 : 0;
  const hasGiftBox = req.body.hasGiftBox === "true" || req.body.hasGiftBox === true ? 1 : 0;
  const image = req.file ? `images/products/${req.file.filename}` : String(req.body.image || "images/products/w001.jpg").trim();

  // Optional initial variant
  const initLabel = String(req.body.variantLabel || "Phiên bản tiêu chuẩn").trim();
  const initVintage = req.body.vintage ? parseInt(req.body.vintage, 10) : null;
  const initPrice = parseInt(req.body.price || 0, 10);
  const initOldPrice = req.body.oldPrice ? parseInt(req.body.oldPrice, 10) : null;
  const initStock = parseInt(req.body.stock || 0, 10);
  const initScore = parseInt(req.body.score || 90, 10);
  const initIsGift = req.body.isGift === "true" || req.body.isGift === true ? 1 : 0;

  if (name.length < 2 || producer.length < 2) {
    return res.status(400).json({ error: "Tên sản phẩm và nhà sản xuất tối thiểu 2 ký tự." });
  }
  if (!Number.isFinite(abv) || abv <= 0 || abv > 80) {
    return res.status(400).json({ error: "Nồng độ ABV không hợp lệ." });
  }
  if (!Number.isInteger(initPrice) || initPrice < 50000) {
    return res.status(400).json({ error: "Giá bán phiên bản đầu tiên phải từ 50.000₫." });
  }
  if (!Number.isInteger(initStock) || initStock < 0) {
    return res.status(400).json({ error: "Tồn kho ban đầu phải là số nguyên >= 0." });
  }

  const id = "w-" + crypto.randomBytes(3).toString("hex");
  const vid = `${id}-${initVintage || "std"}`;
  const profile = {
    body: Math.min(100, Math.max(0, parseInt(req.body.body || 65, 10) || 65)),
    sweetness: Math.min(100, Math.max(0, parseInt(req.body.sweetness || 20, 10) || 20)),
    acidity: Math.min(100, Math.max(0, parseInt(req.body.acidity || 60, 10) || 60)),
    tannin: Math.min(100, Math.max(0, parseInt(req.body.tannin || 55, 10) || 55))
  };

  transaction(() => {
    runNoSave(
      `INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 4.8, 12, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, producer, type, grape, country, region, abv, size, temperature, pairing, story, JSON.stringify(profile), featured, hasGiftBox || initIsGift, image]
    );
    runNoSave(
      `INSERT INTO product_variants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vid, id, initLabel, Number.isInteger(initVintage) ? initVintage : null, initPrice, Number.isInteger(initOldPrice) ? initOldPrice : null, initStock, initScore, initIsGift]
    );
  });

  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "CREATE_PRODUCT",
    target: id,
    details: `${name} (${vid})`,
    ip: req.ip
  });

  res.status(201).json({ ok: true, id, vid });
});

router.patch("/products/:id", uploadProductImage.single("imageFile"), validateUploadedImage, (req, res) => {
  const existing = get("SELECT * FROM products WHERE id = ?", [req.params.id]);
  if (!existing) return res.status(404).json({ error: "Không tìm thấy sản phẩm." });

  const name = String(req.body.name ?? existing.name).trim();
  const producer = String(req.body.producer ?? existing.producer).trim();
  const type = String(req.body.type ?? existing.type).trim();
  const grape = String(req.body.grape ?? existing.grape).trim();
  const country = String(req.body.country ?? existing.country).trim();
  const region = String(req.body.region ?? existing.region).trim();
  const abv = req.body.abv !== undefined ? Number(req.body.abv) : existing.abv;
  const size = req.body.size !== undefined ? parseInt(req.body.size, 10) : existing.size;
  const temperature = String(req.body.temperature ?? existing.temperature).trim();
  const pairing = String(req.body.pairing ?? existing.pairing).trim();
  const story = String(req.body.story ?? existing.story).trim();
  const featured = req.body.featured !== undefined ? (req.body.featured === "true" || req.body.featured === true || req.body.featured === 1 ? 1 : 0) : existing.featured;
  const hasGiftBox = req.body.hasGiftBox !== undefined ? (req.body.hasGiftBox === "true" || req.body.hasGiftBox === true || req.body.hasGiftBox === 1 ? 1 : 0) : existing.has_gift_box;
  const image = req.file ? `images/products/${req.file.filename}` : existing.image;

  if (name.length < 2 || producer.length < 2) {
    return res.status(400).json({ error: "Tên sản phẩm và nhà sản xuất tối thiểu 2 ký tự." });
  }

  run(
    `UPDATE products
     SET name = ?, producer = ?, type = ?, grape = ?, country = ?, region = ?, abv = ?, size = ?, temperature = ?, pairing = ?, story = ?, featured = ?, has_gift_box = ?, image = ?
     WHERE id = ?`,
    [name, producer, type, grape, country, region, abv, size, temperature, pairing, story, featured, hasGiftBox, image, existing.id]
  );

  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "UPDATE_PRODUCT",
    target: existing.id,
    details: name,
    ip: req.ip
  });

  res.json({ ok: true });
});

router.delete("/products/:id", (req, res) => {
  const existing = get("SELECT * FROM products WHERE id = ?", [req.params.id]);
  if (!existing) return res.status(404).json({ error: "Không tìm thấy sản phẩm." });

  const inActiveOrder = get(
    `SELECT COUNT(*) AS cnt FROM order_items oi
     JOIN orders o ON o.code = oi.order_code
     WHERE oi.product_id = ? AND o.status IN ('Chờ xác nhận', 'Đã xác nhận', 'Đang giao')`,
    [existing.id]
  );
  if ((inActiveOrder?.cnt || 0) > 0) {
    return res.status(400).json({ error: "Không thể xóa sản phẩm đang nằm trong đơn hàng chưa hoàn tất." });
  }

  run("DELETE FROM products WHERE id = ?", [existing.id]);
  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "DELETE_PRODUCT",
    target: existing.id,
    details: existing.name,
    ip: req.ip
  });

  res.json({ ok: true });
});

router.post("/products/:id/variants", (req, res) => {
  const prod = get("SELECT * FROM products WHERE id = ?", [req.params.id]);
  if (!prod) return res.status(404).json({ error: "Không tìm thấy sản phẩm." });

  const label = String(req.body.label || "").trim();
  const vintage = req.body.vintage !== "" && req.body.vintage != null ? parseInt(req.body.vintage, 10) : null;
  const price = parseInt(req.body.price, 10);
  const oldPrice = req.body.oldPrice !== "" && req.body.oldPrice != null ? parseInt(req.body.oldPrice, 10) : null;
  const stock = parseInt(req.body.stock ?? 0, 10);
  const score = parseInt(req.body.score ?? 90, 10);
  const isGift = req.body.isGift ? 1 : 0;

  if (label.length < 2) return res.status(400).json({ error: "Tên phiên bản / niên vụ không hợp lệ." });
  if (!Number.isInteger(price) || price < 50000) return res.status(400).json({ error: "Giá bán phải từ 50.000₫." });
  if (!Number.isInteger(stock) || stock < 0) return res.status(400).json({ error: "Tồn kho phải >= 0." });

  const vid = `${prod.id}-${crypto.randomBytes(3).toString("hex")}`;
  transaction(() => {
    runNoSave(
      `INSERT INTO product_variants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vid, prod.id, label, Number.isInteger(vintage) ? vintage : null, price, Number.isInteger(oldPrice) ? oldPrice : null, stock, score, isGift]
    );
    if (isGift) {
      runNoSave("UPDATE products SET has_gift_box = 1 WHERE id = ?", [prod.id]);
    }
  });

  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "CREATE_VARIANT",
    target: vid,
    details: `${prod.name} — ${label} (${price})`,
    ip: req.ip
  });

  res.status(201).json({ ok: true, vid });
});

router.patch("/variants/:vid", (req, res) => {
  const variant = get("SELECT * FROM product_variants WHERE vid = ?", [req.params.vid]);
  if (!variant) return res.status(404).json({ error: "Không tìm thấy phiên bản sản phẩm." });

  const label = String(req.body.label ?? variant.label).trim();
  const price = req.body.price !== undefined ? parseInt(req.body.price, 10) : variant.price;
  const oldPrice = req.body.oldPrice === "" || req.body.oldPrice === null
    ? null
    : (req.body.oldPrice !== undefined ? parseInt(req.body.oldPrice, 10) : variant.old_price);
  const stock = req.body.stock !== undefined ? parseInt(req.body.stock, 10) : variant.stock;

  if (label.length < 2) return res.status(400).json({ error: "Tên phiên bản không hợp lệ." });
  if (!Number.isInteger(price) || price < 50000) return res.status(400).json({ error: "Giá bán phải từ 50.000₫." });
  if (!Number.isInteger(stock) || stock < 0) return res.status(400).json({ error: "Tồn kho không hợp lệ." });

  run(
    "UPDATE product_variants SET label = ?, price = ?, old_price = ?, stock = ? WHERE vid = ?",
    [label, price, Number.isInteger(oldPrice) ? oldPrice : null, stock, variant.vid]
  );

  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "UPDATE_VARIANT",
    target: variant.vid,
    details: `price=${price}, stock=${stock}`,
    ip: req.ip
  });

  res.json({ ok: true });
});

router.delete("/variants/:vid", (req, res) => {
  const variant = get("SELECT * FROM product_variants WHERE vid = ?", [req.params.vid]);
  if (!variant) return res.status(404).json({ error: "Không tìm thấy phiên bản sản phẩm." });

  const siblings = get("SELECT COUNT(*) AS cnt FROM product_variants WHERE product_id = ?", [variant.product_id]);
  if ((siblings?.cnt || 0) <= 1) {
    return res.status(400).json({ error: "Sản phẩm phải có ít nhất 1 phiên bản/niên vụ. Hãy xóa sản phẩm nếu muốn gỡ bỏ hoàn toàn." });
  }

  run("DELETE FROM product_variants WHERE vid = ?", [variant.vid]);
  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "DELETE_VARIANT",
    target: variant.vid,
    details: variant.label,
    ip: req.ip
  });

  res.json({ ok: true });
});

router.patch("/variants/:vid/stock", (req, res) => {
  const nextStock = Number(req.body.stock);
  if (!Number.isInteger(nextStock) || nextStock < 0) {
    return res.status(400).json({ error: "Số lượng tồn kho không hợp lệ." });
  }

  const variant = get("SELECT * FROM product_variants WHERE vid = ?", [req.params.vid]);
  if (!variant) return res.status(404).json({ error: "Không tìm thấy phiên bản sản phẩm." });

  run("UPDATE product_variants SET stock = ? WHERE vid = ?", [nextStock, variant.vid]);
  logAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: "UPDATE_STOCK",
    target: variant.vid,
    details: `${variant.stock} -> ${nextStock}`,
    ip: req.ip
  });

  res.json({ ok: true, stock: nextStock });
});

router.patch("/supports/:id/resolve", (req, res) => {
  run("UPDATE support_tickets SET status = 'resolved' WHERE id = ?", [req.params.id]);
  logAudit({ actorId: req.user.id, actorEmail: req.user.email, action: "RESOLVE_TICKET", target: req.params.id, ip: req.ip });
  res.json({ ok: true });
});

module.exports = router;
