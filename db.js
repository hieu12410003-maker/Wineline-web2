const fs = require("fs");
const path = require("path");
const initSqlJs = require("sql.js");
const bcrypt = require("bcryptjs");

const DB_PATH = path.join(__dirname, "..", "data", "wineline.db");
let db = null;

function persist() {
  if (!db) return;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}

function run(sql, params = []) {
  db.run(sql, params);
  persist();
}

function runNoSave(sql, params = []) {
  db.run(sql, params);
}

function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return row;
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function transaction(fn) {
  db.run("BEGIN TRANSACTION");
  try {
    const result = fn();
    db.run("COMMIT");
    persist();
    return result;
  } catch (err) {
    try { db.run("ROLLBACK"); } catch {}
    throw err;
  }
}

function logAudit({ actorId = null, actorEmail = "system", action, target = "", details = "", ip = "" }) {
  try {
    run(
      `INSERT INTO audit_logs (actor_id, actor_email, action, target, details, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [actorId, actorEmail, action, target, details, ip, new Date().toISOString()]
    );
  } catch (e) {
    console.error("Audit log error:", e.message);
  }
}

const SEED_PRODUCTS = [
  {
    id: "w001", name: "Château Panet Saint-Émilion Grand Cru", producer: "Château Panet",
    type: "Vang đỏ", grape: "Merlot, Cabernet Franc", country: "Pháp", region: "Bordeaux, Pháp",
    abv: 14, size: 750, rating: 4.8, reviews: 52, temperature: "16–18°C",
    pairing: "Bò nướng, sườn cừu, phô mai ủ lâu",
    story: "Mận chín, tiêu đen và gỗ tuyết tùng. Tannin mượt mà, hậu vị sâu và cân bằng chuẩn mực vùng Saint-Émilion.",
    profile: { body: 78, sweetness: 20, acidity: 58, tannin: 72 },
    featured: 1, hasGiftBox: 1, image: "images/products/w001.jpg",
    variants: [
      { vid: "w001-1997", label: "Niên vụ 1997 (Chai tiêu chuẩn)", vintage: 1997, price: 3200000, oldPrice: null, stock: 6, score: 94, isGift: 0 },
      { vid: "w001-2015", label: "Niên vụ 2015 (Chai tiêu chuẩn)", vintage: 2015, price: 2450000, oldPrice: 2700000, stock: 12, score: 92, isGift: 0 },
      { vid: "w001-2015-gift", label: "Niên vụ 2015 + Hộp gỗ sơn mài", vintage: 2015, price: 2850000, oldPrice: null, stock: 5, score: 92, isGift: 1 }
    ]
  },
  {
    id: "w002", name: "Pio Cesare Barolo DOCG", producer: "Pio Cesare",
    type: "Vang đỏ", grape: "Nebbiolo", country: "Ý", region: "Piedmont, Ý",
    abv: 14.5, size: 750, rating: 4.9, reviews: 50, temperature: "16–18°C",
    pairing: "Thịt hầm rượu vang, nấm porcini, truffle",
    story: "Hoa hồng khô, anh đào chua và gia vị ấm. Cấu trúc chặt chẽ, nhiều tầng hương đẳng cấp từ nhà làm vang huyền thoại Piedmont.",
    profile: { body: 82, sweetness: 15, acidity: 76, tannin: 84 },
    featured: 1, hasGiftBox: 1, image: "images/products/w002.jpg",
    variants: [
      { vid: "w002-2008", label: "Niên vụ 2008 (Sưu tầm)", vintage: 2008, price: 4600000, oldPrice: 5100000, stock: 4, score: 96, isGift: 0 },
      { vid: "w002-2017", label: "Niên vụ 2017 + Hộp quà da", vintage: 2017, price: 3650000, oldPrice: null, stock: 9, score: 94, isGift: 1 }
    ]
  },
  {
    id: "w003", name: "Pascal Bouchard Chablis 1er Cru Montmains", producer: "Pascal Bouchard",
    type: "Vang trắng", grape: "Chardonnay", country: "Pháp", region: "Burgundy, Pháp",
    abv: 12.5, size: 750, rating: 4.7, reviews: 48, temperature: "9–11°C",
    pairing: "Hàu tươi, sò điệp áp chảo, cá nướng",
    story: "Chanh vàng, táo xanh và khoáng chất đá vôi tinh khiết. Tươi sáng, thanh lịch với hậu vị sắc nét.",
    profile: { body: 42, sweetness: 12, acidity: 86, tannin: 8 },
    featured: 1, hasGiftBox: 0, image: "images/products/w003.jpg",
    variants: [
      { vid: "w003-2012", label: "Niên vụ 2012", vintage: 2012, price: 1680000, oldPrice: null, stock: 10, score: 92, isGift: 0 },
      { vid: "w003-2021", label: "Niên vụ 2021", vintage: 2021, price: 1490000, oldPrice: null, stock: 18, score: 91, isGift: 0 }
    ]
  },
  {
    id: "w004", name: "Taittinger Brut Millésimé Champagne", producer: "Champagne Taittinger",
    type: "Champagne", grape: "Chardonnay, Pinot Noir", country: "Pháp", region: "Champagne, Pháp",
    abv: 12, size: 750, rating: 4.9, reviews: 51, temperature: "7–9°C",
    pairing: "Sushi, tôm hùm hấp, trứng cá tầm",
    story: "Bánh mì nướng brioche, hạnh nhân và vỏ chanh vàng. Bọt khí siêu mịn, cân bằng hoàn hảo giữa độ tươi và chiều sâu.",
    profile: { body: 38, sweetness: 18, acidity: 88, tannin: 5 },
    featured: 1, hasGiftBox: 1, image: "images/products/w004.jpg",
    variants: [
      { vid: "w004-2008", label: "Millésimé 2008 (Chai lẻ)", vintage: 2008, price: 4650000, oldPrice: null, stock: 7, score: 95, isGift: 0 },
      { vid: "w004-2008-gift", label: "Millésimé 2008 + Hộp quà 2 ly Flute", vintage: 2008, price: 5250000, oldPrice: 5600000, stock: 3, score: 95, isGift: 1 }
    ]
  },
  {
    id: "w005", name: "Lagavulin 16 Year Old Single Malt Whisky", producer: "Lagavulin Distillery",
    type: "Whisky", grape: "Mạch nha đơn cất (Islay)", country: "Scotland", region: "Islay, Scotland",
    abv: 43, size: 700, rating: 4.8, reviews: 54, temperature: "18–20°C",
    pairing: "Sô-cô-la đen 70%, hạt rang, phô mai xanh",
    story: "Khói than bùn đặc trưng vùng Islay hòa quyện mật ong, táo nướng và gỗ sồi sherry. Biểu tượng quà biếu sếp đẳng cấp.",
    profile: { body: 76, sweetness: 46, acidity: 24, tannin: 42 },
    featured: 1, hasGiftBox: 1, image: "images/products/w005.jpg",
    variants: [
      { vid: "w005-std", label: "Hộp giấy tiêu chuẩn 700ml", vintage: null, price: 6300000, oldPrice: null, stock: 7, score: 93, isGift: 0 },
      { vid: "w005-vip", label: "Hộp quà gỗ sơn mài + 2 ly pha lê", vintage: null, price: 7150000, oldPrice: 7500000, stock: 4, score: 93, isGift: 1 }
    ]
  },
  {
    id: "w006", name: "Martell Cordon Bleu Extra Old Cognac", producer: "Maison Martell",
    type: "Cognac", grape: "Ugni Blanc (Borderies)", country: "Pháp", region: "Cognac, Pháp",
    abv: 40, size: 700, rating: 4.9, reviews: 49, temperature: "18–20°C",
    pairing: "Gan ngỗng áp chảo, bánh tart táo, xì gà nhẹ",
    story: "Mơ khô, vỏ cam kẹo và hạt dẻ rang. Chất rượu mượt mà, tròn vị và kéo dài bất tận — lựa chọn hàng đầu biếu đối tác VIP.",
    profile: { body: 72, sweetness: 52, acidity: 28, tannin: 35 },
    featured: 1, hasGiftBox: 1, image: "images/products/w006.jpg",
    variants: [
      { vid: "w006-std", label: "Phiên bản tiêu chuẩn 700ml", vintage: null, price: 7400000, oldPrice: null, stock: 6, score: 95, isGift: 0 },
      { vid: "w006-vip", label: "Hộp quà doanh nghiệp + 2 ly Tulip", vintage: null, price: 8200000, oldPrice: null, stock: 3, score: 95, isGift: 1 }
    ]
  },
  {
    id: "w007", name: "Twisted Nose Winchester Dry Gin", producer: "Winchester Distillery",
    type: "Gin", grape: "Bách xù, cải xoong, vỏ chanh", country: "Anh", region: "Winchester, Anh",
    abv: 40, size: 500, rating: 4.6, reviews: 46, temperature: "Ướp lạnh / Đá viên",
    pairing: "Hàu tươi, cá hồi hun khói, tonic thủ công",
    story: "Chưng cất thủ công theo mẻ nhỏ với 10 loại thảo mộc. Hương bách xù khô, sắc nét và thanh mát.",
    profile: { body: 34, sweetness: 8, acidity: 44, tannin: 4 },
    featured: 0, hasGiftBox: 0, image: "images/products/w007.jpg",
    variants: [
      { vid: "w007-std", label: "Chai thủ công 500ml", vintage: null, price: 1150000, oldPrice: null, stock: 15, score: 90, isGift: 0 }
    ]
  },
  {
    id: "w008", name: "Vignobles Roussellet Pinot Noir", producer: "Vignobles Roussellet",
    type: "Vang đỏ", grape: "Pinot Noir", country: "Pháp", region: "Loire & Bourgogne, Pháp",
    abv: 13.5, size: 750, rating: 4.7, reviews: 50, temperature: "14–16°C",
    pairing: "Vịt quay, nấm xào bơ tỏi, thịt nguội",
    story: "Dâu rừng chín, trà đen và nốt đất ẩm thanh lịch. Mềm mại, thanh thoát, cực kỳ dễ kết hợp ẩm thực Á – Âu.",
    profile: { body: 52, sweetness: 18, acidity: 70, tannin: 48 },
    featured: 0, hasGiftBox: 1, image: "images/products/w008.jpg",
    variants: [
      { vid: "w008-2020", label: "Niên vụ 2020 (Chai lẻ)", vintage: 2020, price: 2150000, oldPrice: null, stock: 11, score: 91, isGift: 0 },
      { vid: "w008-2020-gift", label: "Niên vụ 2020 + Hộp quà giấy cứng", vintage: 2020, price: 2350000, oldPrice: null, stock: 6, score: 91, isGift: 1 }
    ]
  },
  {
    id: "w009", name: "Les Trois Cyprès Rosé de Provence", producer: "Les Trois Cyprès",
    type: "Vang hồng", grape: "Grenache, Cinsault", country: "Pháp", region: "Provence, Pháp",
    abv: 12.5, size: 750, rating: 4.5, reviews: 47, temperature: "8–10°C",
    pairing: "Salad Địa Trung Hải, hải sản nướng",
    story: "Dâu tây tươi, đào trắng và hoa cam dịu nhẹ. Tươi mát và thanh lịch cho tiệc ngoài trời.",
    profile: { body: 38, sweetness: 25, acidity: 64, tannin: 12 },
    featured: 0, hasGiftBox: 0, image: "images/products/w009.jpg",
    variants: [
      { vid: "w009-2010", label: "Niên vụ 2010 (Ưu đãi)", vintage: 2010, price: 1380000, oldPrice: 1550000, stock: 14, score: 90, isGift: 0 }
    ]
  },
  {
    id: "w010", name: "Schloss Saarfels Riesling Trocken", producer: "Vereinigte Hospitien",
    type: "Vang trắng", grape: "Riesling", country: "Đức", region: "Mosel, Đức",
    abv: 12, size: 750, rating: 4.8, reviews: 51, temperature: "8–10°C",
    pairing: "Hải sản cay nhẹ, cá hấp xì dầu, gỏi cuốn",
    story: "Đào trắng, chanh xanh và khoáng đá phiến đặc trưng Mosel. Độ chua sống động và sảng khoái.",
    profile: { body: 42, sweetness: 34, acidity: 88, tannin: 5 },
    featured: 0, hasGiftBox: 0, image: "images/products/w010.jpg",
    variants: [
      { vid: "w010-2021", label: "Niên vụ 2021", vintage: 2021, price: 1890000, oldPrice: null, stock: 9, score: 93, isGift: 0 }
    ]
  },
  {
    id: "w011", name: "Niepoort Crusted Port Wine", producer: "Niepoort",
    type: "Vang ngọt", grape: "Touriga Nacional, Tinta Roriz", country: "Bồ Đào Nha", region: "Douro, Bồ Đào Nha",
    abv: 20, size: 750, rating: 4.7, reviews: 48, temperature: "12–14°C",
    pairing: "Phô mai xanh, bánh hạnh nhân, tráng miệng sô-cô-la",
    story: "Mứt quả mọng đỏ, cacao và gia vị ngọt ấm. Đậm đà, sâu lắng với hậu vị kéo dài đặc trưng rượu cường hóa Bồ Đào Nha.",
    profile: { body: 84, sweetness: 82, acidity: 45, tannin: 52 },
    featured: 0, hasGiftBox: 1, image: "images/products/w011.jpg",
    variants: [
      { vid: "w011-2011", label: "Đóng chai 2011 (Chai lẻ)", vintage: 2011, price: 2850000, oldPrice: null, stock: 5, score: 92, isGift: 0 },
      { vid: "w011-2011-gift", label: "Đóng chai 2011 + Hộp gỗ Douro", vintage: 2011, price: 3150000, oldPrice: null, stock: 3, score: 92, isGift: 1 }
    ]
  },
  {
    id: "w012", name: "Alamos Malbec Mendoza", producer: "Alamos (Catena)",
    type: "Vang đỏ", grape: "Malbec", country: "Argentina", region: "Mendoza, Argentina",
    abv: 14, size: 750, rating: 4.6, reviews: 49, temperature: "16–18°C",
    pairing: "Bít tết nướng than, sườn nướng BBQ",
    story: "Mâm xôi đen, mận chín và cacao. Thân rượu đậm vừa, tannin tròn trịa và cực kỳ hợp tiệc nướng.",
    profile: { body: 72, sweetness: 22, acidity: 52, tannin: 62 },
    featured: 0, hasGiftBox: 0, image: "images/products/w012.jpg",
    variants: [
      { vid: "w012-2005", label: "Niên vụ 2005 (Hết hàng)", vintage: 2005, price: 1750000, oldPrice: null, stock: 0, score: 91, isGift: 0 },
      { vid: "w012-2020", label: "Niên vụ 2020 (Còn hàng)", vintage: 2020, price: 1290000, oldPrice: 1450000, stock: 10, score: 90, isGift: 0 }
    ]
  }
];

async function initDb() {
  if (db) return db;
  const SQL = await initSqlJs();
  db = fs.existsSync(DB_PATH)
    ? new SQL.Database(fs.readFileSync(DB_PATH))
    : new SQL.Database();

  db.run(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK(role IN ('customer', 'admin')),
      tier TEXT NOT NULL DEFAULT 'standard' CHECK(tier IN ('standard', 'vip', 'vvip')),
      total_wine_spent INTEGER NOT NULL DEFAULT 0,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      dob TEXT NOT NULL,
      address TEXT DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_used_vouchers (
      user_id TEXT NOT NULL,
      voucher_code TEXT NOT NULL,
      PRIMARY KEY (user_id, voucher_code),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      producer TEXT NOT NULL,
      type TEXT NOT NULL,
      grape TEXT NOT NULL,
      country TEXT NOT NULL,
      region TEXT NOT NULL,
      abv REAL NOT NULL,
      size INTEGER NOT NULL,
      rating REAL NOT NULL,
      reviews INTEGER NOT NULL,
      temperature TEXT NOT NULL,
      pairing TEXT NOT NULL,
      story TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      featured INTEGER NOT NULL DEFAULT 0,
      has_gift_box INTEGER NOT NULL DEFAULT 0,
      image TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_variants (
      vid TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      label TEXT NOT NULL,
      vintage INTEGER,
      price INTEGER NOT NULL,
      old_price INTEGER,
      stock INTEGER NOT NULL DEFAULT 0,
      score INTEGER NOT NULL DEFAULT 90,
      is_gift INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      code TEXT PRIMARY KEY,
      user_id TEXT,
      recipient TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      pay_method TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      tier_discount INTEGER NOT NULL DEFAULT 0,
      discount INTEGER NOT NULL DEFAULT 0,
      shipping_fee INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL,
      voucher TEXT,
      bill_name TEXT,
      bill_url TEXT,
      status TEXT NOT NULL DEFAULT 'Chờ xác nhận',
      restocked INTEGER NOT NULL DEFAULT 0,
      spent_counted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code TEXT NOT NULL,
      product_id TEXT NOT NULL,
      vid TEXT NOT NULL,
      name TEXT NOT NULL,
      variant_label TEXT NOT NULL,
      price INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      FOREIGN KEY (order_code) REFERENCES orders(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS membership_upgrades (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      target_tier TEXT NOT NULL,
      amount INTEGER NOT NULL,
      bill_name TEXT,
      bill_url TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT,
      actor_email TEXT,
      action TEXT NOT NULL,
      target TEXT,
      details TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS login_attempts (
      lock_key TEXT PRIMARY KEY,
      fails INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Safe migration for existing DBs missing shipping_fee column
  const orderCols = all("PRAGMA table_info(orders)").map(c => c.name);
  if (!orderCols.includes("shipping_fee")) {
    db.run("ALTER TABLE orders ADD COLUMN shipping_fee INTEGER NOT NULL DEFAULT 0");
  }

  if ((get("SELECT COUNT(*) AS cnt FROM products")?.cnt || 0) === 0) {
    transaction(() => {
      for (const p of SEED_PRODUCTS) {
        runNoSave(
          `INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [p.id, p.name, p.producer, p.type, p.grape, p.country, p.region, p.abv, p.size, p.rating, p.reviews, p.temperature, p.pairing, p.story, JSON.stringify(p.profile), p.featured, p.hasGiftBox, p.image]
        );
        for (const v of p.variants) {
          runNoSave(
            `INSERT INTO product_variants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [v.vid, p.id, v.label, v.vintage, v.price, v.oldPrice, v.stock, v.score, v.isGift]
          );
        }
      }
    });
  }

  // Only seed demo accounts in non-production when explicitly enabled
  const shouldSeedDemo =
    process.env.NODE_ENV !== "production" &&
    process.env.SEED_DEMO_ACCOUNTS === "true";

  if ((get("SELECT COUNT(*) AS cnt FROM users")?.cnt || 0) === 0 && shouldSeedDemo) {
    transaction(() => {
      runNoSave(
        `INSERT INTO users (id, role, tier, total_wine_spent, full_name, email, phone, dob, address, password_hash, created_at)
         VALUES ('USR-001', 'customer', 'standard', 0, 'Nguyễn Minh Hiếu', 'hieu12410003@caodangvietmyhanoi.edu.vn', '0912345678', '2000-05-15', 'Số 78 Vũ Phạm Hàm, Cầu Giấy, Hà Nội', ?, ?)`,
        [bcrypt.hashSync("Wine@1234", 10), new Date().toISOString()]
      );
      runNoSave(
        `INSERT INTO users (id, role, tier, total_wine_spent, full_name, email, phone, dob, address, password_hash, created_at)
         VALUES ('ADM-001', 'admin', 'standard', 0, 'Quản trị viên WineLine', 'admin@wineline.vn', '0901234567', '1995-01-10', 'Showroom WineLine — 78 Vũ Phạm Hàm, Hà Nội', ?, ?)`,
        [bcrypt.hashSync("Admin@1234", 10), new Date().toISOString()]
      );
    });
  }

  persist();
  return db;
}

module.exports = { initDb, get, all, run, runNoSave, transaction, logAudit };
