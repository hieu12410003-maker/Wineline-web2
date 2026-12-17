# Wineline V4.1 — Full-Stack Web Application (Đã nâng cấp bảo mật & hiệu năng)

## 1. Các hạng mục đã khắc phục & bổ sung so với bản gốc
- **Bảo mật biên lai chuyển khoản (`private_uploads/bills/` + `GET /api/bills/:filename`):** Không còn phục vụ công khai thư mục `/uploads`. Chỉ Quản trị viên hoặc chính chủ đơn hàng/gói nâng hạng mới xem được ảnh biên lai.
- **Kiểm tra chữ ký tệp (Magic Bytes):** Kiểm tra thực sự byte đầu của tệp JPG/PNG/WEBP tải lên và tự động xóa ngay nếu tệp giả mạo.
- **Bảo mật xác thực & CSP:**
  - Bắt buộc `JWT_SECRET` tối thiểu 32 ký tự (loại bỏ fallback yếu).
  - Bật Helmet Content Security Policy (không dùng `'unsafe-inline'` cho `script-src`).
  - Kiểm tra `Origin`/`Referer` cho các yêu cầu ghi `/api/*` (bảo vệ CSRF bổ sung bên cạnh `SameSite=Strict`).
  - Lưu lịch sử khóa đăng nhập sai vào SQLite (`login_attempts`) và kiểm tra mật khẩu theo thời gian hằng số (chống timing attack).
  - Tự động chỉ tạo tài khoản mẫu khi `NODE_ENV !== "production"` và `SEED_DEMO_ACCOUNTS=true`.
- **Nghiệp vụ hoàn chỉnh:**
  - Tính **phí vận chuyển 45.000₫** cho đơn thường dưới 2.000.000₫; miễn phí cho đơn từ 2.000.000₫ trở lên hoặc thành viên VIP/VVIP. Tích lũy lên hạng VIP chỉ tính theo tiền rượu (không cộng phí ship).
  - Bắt buộc đăng nhập với mã giảm giá giới hạn 1 lần/tài khoản (`WINELINE10`).
  - Luồng **Quên mật khẩu / Đặt lại mật khẩu** (`POST /api/auth/forgot-password`, `POST /api/auth/reset-password`) với mã xác thực 6 chữ số băm SHA-256 hết hạn sau 15 phút.
  - Chặn xóa tài khoản khi còn đơn hàng đang xử lý (`Chờ xác nhận`, `Đã xác nhận`, `Đang giao`) và chặn chuyển ngược trạng thái đơn đã giao/đã hủy.
  - Cổng Quản trị hỗ trợ **Thêm / Sửa / Xóa sản phẩm & niên vụ** và tab **Nhật ký bảo mật (`audit_logs`)**.
- **Tối ưu Frontend:**
  - Tách riêng `public/index.html`, `public/css/styles.css` và `public/js/app.js`; gỡ bỏ hoàn toàn 668 KB ảnh Base64 nhúng cứng và tầng `localStorage` chứa tài khoản/mật khẩu demo.
  - Tối ưu nén 12 ảnh sản phẩm trong `public/images/products/` (giảm hơn 80% dung lượng).

## 2. Hướng dẫn cài đặt & khởi chạy
1. Cài đặt thư viện (Node.js >= 18):
   ```bash
   npm install
   ```
2. Kiểm tra cấu hình trong `.env` (mặc định chạy ở cổng `3000`, `NODE_ENV=development`).
3. (Tùy chọn) Tạo tài khoản Quản trị mới qua CLI:
   ```bash
   npm run create-admin
   ```
4. Khởi động máy chủ:
   ```bash
   npm start
   ```
5. Truy cập ứng dụng tại: `http://localhost:3000`

## 3. Tài khoản mẫu (môi trường phát triển)
*(Chỉ tự tạo khi `NODE_ENV=development` và `SEED_DEMO_ACCOUNTS=true`)*
- **Khách hàng (Thường):** `hieu12410003@caodangvietmyhanoi.edu.vn` (hoặc `0912345678`) / MK: `Wine@1234`
- **Quản trị viên (Admin):** `admin@wineline.vn` (hoặc `0901234567`) / MK: `Admin@1234`
