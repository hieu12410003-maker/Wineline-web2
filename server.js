require("dotenv").config();
const path = require("path");
const express = require("express");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const { initDb } = require("./src/db");
const { getJwtSecret, attachUser, csrfOriginCheck } = require("./src/middleware/auth");
const authRoutes = require("./src/routes/auth");
const catalogRoutes = require("./src/routes/catalog");
const orderRoutes = require("./src/routes/orders");
const membershipRoutes = require("./src/routes/memberships");
const supportRoutes = require("./src/routes/supports");
const adminRoutes = require("./src/routes/admin");
const fileRoutes = require("./src/routes/files");

// Fail fast if JWT_SECRET is missing or weak
getJwtSecret();

const app = express();
const PORT = process.env.PORT || 3000;

app.disable("x-powered-by");

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
        "img-src": ["'self'", "data:", "blob:"],
        "object-src": ["'none'"],
        "base-uri": ["'self'"],
        "frame-ancestors": ["'none'"]
      }
    }
  })
);

app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(attachUser);

const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 300 });
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: "Quá nhiều yêu cầu đăng nhập từ IP này. Vui lòng thử lại sau 15 phút." }
});

app.use("/api", apiLimiter);
app.use("/api", csrfOriginCheck);
app.use("/api/auth/login", loginLimiter);

app.use("/api/auth", authRoutes);
app.use("/api", catalogRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/memberships", membershipRoutes);
app.use("/api/supports", supportRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/bills", fileRoutes);

app.use(express.static(path.join(__dirname, "public"), { maxAge: "1d" }));

app.use((err, _req, res, _next) => {
  if (err && err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ error: "Dung lượng tệp tải lên vượt quá giới hạn 5MB." });
  }
  res.status(400).json({ error: err.message || "Lỗi xử lý yêu cầu." });
});

initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`✓ Wineline V4.1 Server đang chạy tại: http://localhost:${PORT}`);
  });
});
