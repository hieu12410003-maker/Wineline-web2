require("dotenv").config();
const crypto = require("crypto");
const readline = require("readline");
const bcrypt = require("bcryptjs");
const { initDb, get, run, logAudit } = require("../src/db");
const { normalizePhone, isValidVNPhone, isValidEmail, isValidName, isValidPassword } = require("../src/utils/validators");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(resolve => rl.question(q, ans => resolve(ans.trim())));

(async () => {
  await initDb();
  console.log("\n=== TẠO TÀI KHOẢN QUẢN TRỊ WINELINE ===\n");

  const fullName = await ask("1. Họ tên Quản trị viên: ");
  const email = (await ask("2. Email đăng nhập: ")).toLowerCase();
  const phone = normalizePhone(await ask("3. Số điện thoại (10 số): "));
  const password = await ask("4. Mật khẩu (>= 8 ký tự, gồm chữ hoa, thường, số): ");

  if (!isValidName(fullName)) throw new Error("Họ tên không hợp lệ.");
  if (!isValidEmail(email)) throw new Error("Email không hợp lệ.");
  if (!isValidVNPhone(phone)) throw new Error("Số điện thoại Việt Nam phải gồm 10 chữ số.");
  if (!isValidPassword(password)) {
    throw new Error("Mật khẩu phải từ 8 ký tự, gồm chữ hoa, chữ thường và chữ số.");
  }

  if (get("SELECT id FROM users WHERE email = ? OR phone = ?", [email, phone])) {
    throw new Error("Email hoặc SĐT đã tồn tại trong hệ thống.");
  }

  const id = "ADM-" + crypto.randomBytes(3).toString("hex").toUpperCase();
  const hash = await bcrypt.hash(password, 10);

  run(
    `INSERT INTO users (id, role, tier, total_wine_spent, full_name, email, phone, dob, address, password_hash, created_at)
     VALUES (?, 'admin', 'standard', 0, ?, ?, ?, '1995-01-01', 'Showroom WineLine', ?, ?)`,
    [id, fullName, email, phone, hash, new Date().toISOString()]
  );

  logAudit({ actorId: id, actorEmail: email, action: "ADMIN_CREATED_VIA_CLI", target: id, ip: "127.0.0.1-CLI" });

  console.log(`\n✓ Đã tạo tài khoản Quản trị: ${email} (Mã: ${id})\n`);
  rl.close();
})().catch(err => {
  console.error("\n✗ Lỗi:", err.message);
  rl.close();
  process.exit(1);
});
