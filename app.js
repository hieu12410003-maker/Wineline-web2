(() => {
  "use strict";

  const CATEGORIES = ["Tất cả", "Vang đỏ", "Vang trắng", "Champagne", "Whisky", "Cognac", "Vang hồng", "Vang ngọt", "Gin"];
  const FREE_SHIPPING = 2000000;
  const STANDARD_SHIPPING_FEE = 45000;
  const MAX_PER_VARIANT = 12;
  const VIP_AUTO_SPEND_THRESHOLD = 30000000;
  const MAX_BILL_BYTES = 5 * 1024 * 1024;
  const ALLOWED_BILL_TYPES = ["image/jpeg", "image/png", "image/webp"];

  const MEMBERSHIP_PLANS = {
    standard: { key: "standard", label: "Thường", price: 0, discountPct: 0, freeShip: false },
    vip: { key: "vip", label: "VIP", price: 5000000, discountPct: 8, freeShip: true },
    vvip: { key: "vvip", label: "VVIP", price: 20000000, discountPct: 15, freeShip: true }
  };

  const VOUCHERS = {
    WINELINE10: { code: "WINELINE10", type: "percent", value: 10, maxDiscount: 500000, minOrder: 2000000, onePerAccount: true },
    GIFT200: { code: "GIFT200", type: "fixed", value: 200000, maxDiscount: 200000, minOrder: 3000000, onePerAccount: false }
  };

  const ORDER_TRANSITIONS = {
    "Chờ xác nhận": ["Chờ xác nhận", "Đã xác nhận", "Đang giao", "Đã giao", "Đã hủy"],
    "Đã xác nhận": ["Đã xác nhận", "Đang giao", "Đã giao", "Đã hủy"],
    "Đang giao": ["Đang giao", "Đã giao", "Đã hủy"],
    "Đã giao": ["Đã giao"],
    "Đã hủy": ["Đã hủy"]
  };

  const LS_KEYS = {
    age: "wineline_age_v4",
    cart: "wineline_cart_v4"
  };

  /* =========================================================================
     APP STATE (Server-authoritative except cart & age gate)
     ========================================================================= */
  let products = [];
  let currentUser = null;
  let myOrders = [];
  let myUpgradeReqs = [];
  let adminData = { orders: [], memberships: [], users: [], tickets: [], auditLogs: [] };
  let cart = readLS(LS_KEYS.cart, []);
  let appliedVoucherCode = null;

  let activeCategory = "Tất cả";
  let activeAccountTab = "login";
  let activeAdminTab = "overview";
  let quickState = { productId: null, vid: null };
  let pendingBillFile = null;
  let pendingMemberBillFile = null;
  let editingProductId = null;
  let toastTimer = null;

  /* =========================================================================
     UTILITIES & API CLIENT
     ========================================================================= */
  function readLS(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeLS(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function money(n) {
    return Number(n || 0).toLocaleString("vi-VN") + "₫";
  }

  function escapeHtml(str) {
    return String(str ?? "").replace(/[&<>"']/g, ch => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
    ));
  }

  function normalizeText(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d");
  }

  function toast(msg, type = "") {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "show" + (type ? " " + type : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3600);
  }

  async function api(url, opts = {}) {
    const isForm = opts.body instanceof FormData;
    const headers = isForm ? { ...(opts.headers || {}) } : { "Content-Type": "application/json", ...(opts.headers || {}) };
    const res = await fetch(url, {
      credentials: "same-origin",
      ...opts,
      headers
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Lỗi máy chủ (HTTP ${res.status})`);
    }
    return data;
  }

  function normalizePhone(raw) {
    let cleaned = String(raw || "").replace(/[\s.\-()]/g, "");
    if (cleaned.startsWith("+84")) cleaned = "0" + cleaned.slice(3);
    else if (cleaned.startsWith("84") && cleaned.length === 11) cleaned = "0" + cleaned.slice(2);
    return cleaned;
  }

  function validateName(raw) {
    const name = String(raw || "").trim().replace(/\s+/g, " ");
    if (name.length < 2 || name.length > 60) {
      return { ok: false, error: "Họ tên phải từ 2 đến 60 ký tự." };
    }
    if (/[0-9!@#$%^&*()_+=\[\]{};:"\\|,<>/?~`]/.test(name)) {
      return { ok: false, error: "Họ tên không được chứa chữ số hoặc ký tự đặc biệt." };
    }
    return { ok: true, value: name };
  }

  function validatePhone(raw) {
    const phone = normalizePhone(raw);
    if (!phone) return { ok: false, error: "Vui lòng nhập số điện thoại." };
    if (!/^(03|05|07|08|09)\d{8}$/.test(phone)) {
      return { ok: false, error: "SĐT Việt Nam phải gồm 10 chữ số, bắt đầu bằng 03, 05, 07, 08 hoặc 09." };
    }
    return { ok: true, value: phone };
  }

  function validateEmail(raw) {
    const email = String(raw || "").trim().toLowerCase();
    if (!email) return { ok: false, error: "Vui lòng nhập địa chỉ email." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return { ok: false, error: "Địa chỉ email không đúng định dạng." };
    }
    return { ok: true, value: email };
  }

  function evaluatePassword(pw) {
    const s = String(pw || "");
    const checks = {
      len: s.length >= 8,
      upper: /[A-Z]/.test(s),
      lower: /[a-z]/.test(s),
      num: /[0-9]/.test(s)
    };
    const score = Object.values(checks).filter(Boolean).length;
    const ok = checks.len && checks.upper && checks.lower && checks.num;
    return { ok, checks, score };
  }

  function calculateAge(year, month, day) {
    const y = Number(year), m = Number(month), d = Number(day);
    const dob = new Date(y, m - 1, d);
    if (dob.getFullYear() !== y || dob.getMonth() !== m - 1 || dob.getDate() !== d) {
      return { valid: false, error: "Ngày sinh không tồn tại trên lịch." };
    }
    const now = new Date();
    if (dob > now) return { valid: false, error: "Ngày sinh không được ở tương lai." };
    let age = now.getFullYear() - y;
    const mDiff = now.getMonth() - (m - 1);
    if (mDiff < 0 || (mDiff === 0 && now.getDate() < d)) age--;
    if (age > 120) return { valid: false, error: "Năm sinh không hợp lệ." };
    if (age < 18) {
      return { valid: false, underage: true, age, error: `Bạn hiện ${age} tuổi — chưa đủ 18 tuổi hợp pháp để truy cập nội dung đồ uống có cồn.` };
    }
    const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return { valid: true, age, iso };
  }

  function validateDobString(isoStr) {
    if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) {
      return { ok: false, error: "Vui lòng chọn ngày sinh hợp lệ." };
    }
    const [y, m, d] = isoStr.split("-").map(Number);
    const res = calculateAge(y, m, d);
    if (!res.valid) return { ok: false, error: res.error };
    return { ok: true, value: res.iso, age: res.age };
  }

  function validateReceiptFile(file) {
    if (!file) return { ok: false, error: "Vui lòng chọn ảnh biên lai chuyển khoản." };
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ALLOWED_BILL_TYPES.includes(file.type) || !["jpg", "jpeg", "png", "webp"].includes(ext)) {
      return { ok: false, error: `Từ chối tệp "${file.name}": Chỉ chấp nhận ảnh JPG, PNG hoặc WEBP.` };
    }
    if (file.size <= 0 || file.size > MAX_BILL_BYTES) {
      return { ok: false, error: "Dung lượng ảnh biên lai không hợp lệ (tối đa 5MB)." };
    }
    return { ok: true };
  }

  function tierBadgeHtml(user) {
    if (!user) return "";
    if (user.role === "admin") return '<span class="tier-badge admin">Quản lý (Admin)</span>';
    const t = user.tier || "standard";
    const lbl = MEMBERSHIP_PLANS[t]?.label || "Thường";
    return `<span class="tier-badge ${t}">${lbl}</span>`;
  }

  function stockBadge(stock) {
    if (stock <= 0) return '<span class="stock out">Tạm hết hàng</span>';
    if (stock <= 5) return `<span class="stock low">Chỉ còn ${stock} chai</span>`;
    return `<span class="stock">Còn ${stock} chai</span>`;
  }

  function getProductPrimaryVariant(product) {
    return product.variants.find(v => v.stock > 0) || product.variants[0];
  }

  function findProductAndVariant(productId, vid) {
    const product = products.find(p => p.id === productId);
    if (!product || !product.variants.length) return null;
    const variant = product.variants.find(v => v.vid === vid) || product.variants[0];
    return { product, variant };
  }

  function attachImageFallbacks(root) {
    root.querySelectorAll("[data-product-image]").forEach(img => {
      const fb = img.parentElement.querySelector(".photo-placeholder");
      const fail = () => {
        if (img.dataset.failed) return;
        img.dataset.failed = "1";
        img.hidden = true;
        if (fb) fb.hidden = false;
      };
      img.addEventListener("error", fail, { once: true });
      if (img.complete && img.naturalWidth === 0) fail();
    });
  }

  /* =========================================================================
     DATA SYNC WITH SERVER
     ========================================================================= */
  async function loadProducts() {
    const data = await api("/api/products");
    products = data.products || [];
    renderCatalog();
    renderSommelierPick();
    renderCart();
  }

  async function loadMe() {
    try {
      const data = await api("/api/auth/me");
      currentUser = data.user || null;
    } catch {
      currentUser = null;
    }
    renderAccountHeader();
    if (currentUser && currentUser.role === "customer") {
      await loadCustomerData();
    } else {
      myOrders = [];
      myUpgradeReqs = [];
    }
  }

  async function loadCustomerData() {
    if (!currentUser || currentUser.role !== "customer") return;
    try {
      const [ordRes, memRes] = await Promise.all([
        api("/api/orders/my"),
        api("/api/memberships/my")
      ]);
      myOrders = ordRes.orders || [];
      myUpgradeReqs = memRes.requests || [];
    } catch {
      myOrders = [];
      myUpgradeReqs = [];
    }
  }

  async function loadAdminDashboard() {
    if (!currentUser || currentUser.role !== "admin") return;
    const data = await api("/api/admin/dashboard");
    adminData = data;
  }

  /* =========================================================================
     CATALOG & QUICK VIEW
     ========================================================================= */
  function productCardHtml(product) {
    const primary = getProductPrimaryVariant(product);
    if (!primary) return "";
    const stock = primary.stock;
    const totalStock = product.variants.reduce((s, v) => s + v.stock, 0);
    const hasDiscount = product.variants.some(v => v.oldPrice);
    const variantLabel = product.variants.length > 1
      ? `${product.variants.length} lựa chọn niên vụ / hộp quà`
      : (primary.vintage ? `Niên vụ ${primary.vintage}` : `${product.abv}% ABV · ${product.size}ml`);

    return `<article class="product-card">
      <div class="product-visual" data-view="${escapeHtml(product.id)}">
        <img class="product-photo" src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" loading="lazy" data-product-image>
        <div class="photo-placeholder" hidden><b>${escapeHtml(product.name)}</b><span>Không tải được ảnh chai</span></div>
        <div class="badge-stack">
          <div>${primary.score ? `<span class="tag">${primary.score} PTS</span>` : ""}</div>
          <div style="display:flex;gap:4px;">
            ${product.hasGiftBox ? `<span class="tag gift">HỘP QUÀ</span>` : ""}
            ${hasDiscount ? `<span class="tag sale">ƯU ĐÃI</span>` : ""}
          </div>
        </div>
      </div>
      <div class="product-info">
        <div class="product-meta">
          <span>${escapeHtml(product.type)} · ${escapeHtml(product.country)}</span>
          <span>${product.abv}% · ${product.size}ml</span>
        </div>
        <h3 class="product-title" data-view="${escapeHtml(product.id)}">${escapeHtml(product.name)}</h3>
        <p class="producer">${escapeHtml(product.producer)} · ${escapeHtml(product.grape)}</p>
        <div class="variant-hint"><span class="rating-inline"><span class="rating-stars">★</span> ${Number(product.rating).toFixed(1)}/5 (${product.reviews} khách dùng thử)</span> · ${escapeHtml(variantLabel)}</div>
        <div class="price-row">
          <span class="price">${money(primary.price)}${primary.oldPrice ? `<span class="old-price">${money(primary.oldPrice)}</span>` : ""}</span>
          ${stockBadge(totalStock)}
        </div>
        <div class="card-actions">
          <button class="btn sm" type="button" data-quick-add="${escapeHtml(product.id)}" data-vid="${escapeHtml(primary.vid)}" ${stock > 0 ? "" : "disabled"}>
            ${stock > 0 ? "Thêm vào giỏ" : "Hết hàng"}
          </button>
          <button class="btn sm outline" type="button" data-view="${escapeHtml(product.id)}">Chọn niên vụ</button>
        </div>
      </div>
    </article>`;
  }

  function renderSidebarCategories() {
    const container = document.getElementById("sidebar-categories");
    if (!container) return;
    container.innerHTML = CATEGORIES.map(cat => {
      const count = cat === "Tất cả"
        ? products.length
        : products.filter(p => p.type === cat).length;
      return `<button type="button" class="filter-opt ${cat === activeCategory ? "active" : ""}" data-category="${escapeHtml(cat)}">
        <span>${escapeHtml(cat)}</span><span class="count">${count}</span>
      </button>`;
    }).join("");

    document.querySelectorAll("[data-quick-cat]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.quickCat === activeCategory);
    });
  }

  function getFilteredProducts() {
    const q = normalizeText(document.getElementById("site-search").value);
    const country = document.getElementById("country-filter").value;
    const price = document.getElementById("price-filter").value;
    const abv = document.getElementById("abv-filter").value;
    const onlyInStock = document.getElementById("filter-instock").checked;
    const onlyGift = document.getElementById("filter-gift").checked;
    const onlySale = document.getElementById("filter-sale").checked;
    const sort = document.getElementById("sort-filter").value;

    const list = products.filter(p => {
      const primary = getProductPrimaryVariant(p);
      if (!primary) return false;
      const totalStock = p.variants.reduce((s, v) => s + v.stock, 0);
      const matchCat = activeCategory === "Tất cả"
        || p.type === activeCategory
        || (activeCategory === "Cognac" && (p.type === "Cognac" || p.type === "Gin"));
      const matchCountry = country === "all" || p.country === country;
      const haystack = normalizeText([p.name, p.producer, p.grape, p.region, p.type, ...p.variants.map(v => v.label)].join(" "));
      const matchQ = !q || haystack.includes(q);
      const matchPrice = price === "all"
        || (price === "under2" && primary.price < 2000000)
        || (price === "2to5" && primary.price >= 2000000 && primary.price <= 5000000)
        || (price === "over5" && primary.price > 5000000);
      const matchAbv = abv === "all"
        || (abv === "light" && p.abv < 13)
        || (abv === "medium" && p.abv >= 13 && p.abv <= 15)
        || (abv === "strong" && p.abv >= 20);
      const matchStock = !onlyInStock || totalStock > 0;
      const matchGift = !onlyGift || p.hasGiftBox;
      const matchSale = !onlySale || p.variants.some(v => v.oldPrice);
      return matchCat && matchCountry && matchQ && matchPrice && matchAbv && matchStock && matchGift && matchSale;
    });

    if (sort === "price-asc") list.sort((a, b) => getProductPrimaryVariant(a).price - getProductPrimaryVariant(b).price);
    if (sort === "price-desc") list.sort((a, b) => getProductPrimaryVariant(b).price - getProductPrimaryVariant(a).price);
    if (sort === "rating") list.sort((a, b) => b.rating - a.rating);
    if (sort === "newest") list.sort((a, b) => {
      const va = Math.max(...a.variants.map(v => v.vintage || 0));
      const vb = Math.max(...b.variants.map(v => v.vintage || 0));
      return vb - va;
    });
    return list;
  }

  function renderCatalog() {
    const items = getFilteredProducts();
    const grid = document.getElementById("product-grid");
    grid.innerHTML = items.length
      ? items.map(productCardHtml).join("")
      : `<div class="empty-state">Không tìm thấy chai rượu phù hợp bộ lọc hiện tại.<br><button type="button" class="btn sm outline" style="margin-top:10px" id="empty-reset">Đặt lại bộ lọc</button></div>`;
    document.getElementById("result-count").innerHTML = `Hiển thị <strong>${items.length}</strong> / ${products.length} dòng rượu tuyển chọn`;
    renderSidebarCategories();
    attachImageFallbacks(grid);
  }

  function renderSommelierPick() {
    if (!products.length) return;
    const p = products[0];
    const v = p.variants[0];
    if (!v) return;
    document.getElementById("pick-visual").innerHTML = `<img class="product-photo" src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" data-product-image><div class="photo-placeholder" hidden><b>${escapeHtml(p.name)}</b></div>`;
    document.getElementById("pick-title").textContent = p.name;
    document.getElementById("pick-story").textContent = p.story;
    document.getElementById("pick-pairing").innerHTML = `<strong>Kết hợp ẩm thực:</strong> ${escapeHtml(p.pairing)} · <strong>${v.score}/100 điểm</strong> (tổng hợp từ <strong>${p.reviews} khách hàng dùng thử</strong> · ★ ${Number(p.rating).toFixed(1)}/5)`;
    document.getElementById("pick-profile").innerHTML = Object.entries(p.profile).map(([k, val]) =>
      `<div class="meter"><span>${({ body: "Độ đậm", sweetness: "Độ ngọt", acidity: "Độ chua", tannin: "Độ chát" })[k] || k}</span><div class="meter-track"><div class="meter-fill" style="width:${val}%"></div></div><b>${val}</b></div>`
    ).join("");
    document.getElementById("pick-view").dataset.view = p.id;
    attachImageFallbacks(document.getElementById("pick-visual"));
  }

  function openQuickView(productId, vid = null) {
    const product = products.find(p => p.id === productId);
    if (!product || !product.variants.length) return;
    const selected = product.variants.find(v => v.vid === vid) || getProductPrimaryVariant(product);
    quickState = { productId: product.id, vid: selected.vid };
    renderQuickViewContent();
    const dlg = document.getElementById("quick-dialog");
    if (!dlg.open) dlg.showModal();
  }

  function renderQuickViewContent() {
    const found = findProductAndVariant(quickState.productId, quickState.vid);
    if (!found) return;
    const { product, variant } = found;
    const stock = variant.stock;
    const maxBuy = Math.min(stock, MAX_PER_VARIANT);

    const profileHtml = Object.entries(product.profile).map(([k, val]) =>
      `<div class="meter"><span>${({ body: "Độ đậm", sweetness: "Độ ngọt", acidity: "Độ chua", tannin: "Độ chát" })[k] || k}</span><div class="meter-track"><div class="meter-fill" style="width:${val}%"></div></div><b>${val}</b></div>`
    ).join("");

    const variantsHtml = product.variants.map(v => {
      return `<button type="button" class="variant-btn ${v.vid === variant.vid ? "active" : ""} ${v.stock === 0 ? "soldout" : ""}" data-select-variant="${escapeHtml(v.vid)}">
        <strong>${escapeHtml(v.label)}</strong>
        <small>${money(v.price)} · ${v.stock > 0 ? `Còn ${v.stock}` : "Hết hàng"}</small>
      </button>`;
    }).join("");

    const totalR = product.reviews || 12;
    const s5 = Math.round(totalR * (product.rating >= 4.8 ? 0.80 : (product.rating >= 4.7 ? 0.72 : 0.64)));
    const s4 = Math.round((totalR - s5) * 0.78);
    const s3 = Math.max(0, totalR - s5 - s4);
    const bars = [
      { label: "5 sao", cnt: s5 },
      { label: "4 sao", cnt: s4 },
      { label: "3 sao", cnt: s3 }
    ].map(b => `<div class="trial-bar-row"><span>${b.label}</span><div class="trial-bar-track"><div class="trial-bar-fill" style="width:${Math.round(b.cnt / totalR * 100)}%"></div></div><span>${b.cnt}</span></div>`).join("");

    document.getElementById("quick-content").innerHTML = `<div class="quick-layout">
      <div class="quick-visual">
        <img class="product-photo" src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" data-product-image>
        <div class="photo-placeholder" hidden><b>${escapeHtml(product.name)}</b></div>
        <div class="badge-stack">
          <div>${variant.score ? `<span class="tag">${variant.score} PTS</span>` : ""}</div>
          <div>${variant.isGift ? `<span class="tag gift">SET QUÀ TẶNG</span>` : ""}</div>
        </div>
      </div>
      <div class="quick-details">
        <p class="eyebrow">${escapeHtml(product.type)} · ${escapeHtml(product.region)}</p>
        <h2 id="quick-title">${escapeHtml(product.name)}</h2>
        <p class="quick-sub">${escapeHtml(product.producer)} · Giống nho/Nguyên liệu: ${escapeHtml(product.grape)}</p>

        <div class="detail-spec">
          <div><span>Nồng độ</span><b>${product.abv}% ABV</b></div>
          <div><span>Dung tích</span><b>${product.size} ml</b></div>
          <div><span>Phục vụ</span><b>${escapeHtml(product.temperature)}</b></div>
          <div><span>Tồn kho</span><b>${stock > 0 ? stock + " chai" : "Hết hàng"}</b></div>
        </div>

        <div class="variant-section">
          <span class="variant-label">Chọn niên vụ / Quy cách đóng gói:</span>
          <div class="variant-list">${variantsHtml}</div>
        </div>

        <p style="font-size:12.5px;color:var(--muted);margin:10px 0;">${escapeHtml(product.story)}</p>
        <div class="pick-profile" style="margin:10px 0;">${profileHtml}</div>
        <p style="font-size:12px;color:var(--wine);margin:0 0 10px;"><strong>Kết hợp:</strong> ${escapeHtml(product.pairing)}</p>

        <div class="trial-review-box">
          <div class="trial-review-head">
            <strong style="font-size:12px;color:var(--wine);">Chấm điểm từ ${totalR} khách hàng dùng thử</strong>
            <span class="rating-inline"><span class="rating-stars">★★★★★</span> ${Number(product.rating).toFixed(1)}/5 · ${variant.score}/100 PTS</span>
          </div>
          <div class="trial-review-bars">${bars}</div>
          <div class="trial-quotes">
            <div class="trial-quote">“Hương vị đúng như mô tả, hậu vị cân bằng, đóng gói chống sốc rất chắc chắn.” <span>— Anh Minh Quân (Dùng thử tại Showroom Hà Nội)</span></div>
            <div class="trial-quote">“Nhân viên tư vấn ghép món kỹ, phiên bản hộp quà sang trọng khi biếu đối tác.” <span>— Chị Thảo Linh (Khách dùng thử đợt T11)</span></div>
          </div>
        </div>

        <div class="price-row" style="margin-bottom:12px;">
          <span class="price" style="font-size:18px;">${money(variant.price)}${variant.oldPrice ? `<span class="old-price">${money(variant.oldPrice)}</span>` : ""}</span>
          ${stockBadge(stock)}
        </div>

        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div class="qty-box">
            <button type="button" id="qv-minus" ${stock === 0 ? "disabled" : ""}>−</button>
            <input id="qv-qty" type="number" min="1" max="${Math.max(1, maxBuy)}" value="1" ${stock === 0 ? "disabled" : ""}>
            <button type="button" id="qv-plus" ${stock === 0 ? "disabled" : ""}>+</button>
          </div>
          <button class="btn" type="button" id="qv-add" ${stock === 0 ? "disabled" : ""}>
            ${stock > 0 ? "Thêm vào giỏ hàng" : "Niên vụ này đã hết hàng"}
          </button>
        </div>
        <p class="field-hint" style="margin:8px 0 0;">Tối đa ${MAX_PER_VARIANT} chai/niên vụ/đơn và không vượt quá tồn kho thực tế.</p>
      </div>
    </div>`;
    attachImageFallbacks(document.getElementById("quick-content"));
  }

  /* =========================================================================
     CART, SHIPPING FEE, VIP DISCOUNT & VOUCHERS
     ========================================================================= */
  function saveCart() {
    writeLS(LS_KEYS.cart, cart);
  }

  function addToCart(productId, vid, rawQty = 1) {
    const found = findProductAndVariant(productId, vid);
    if (!found) return;
    const { product, variant } = found;
    if (variant.stock <= 0) return toast("Niên vụ / phiên bản này đã tạm hết hàng.", "error");

    const qty = Number(rawQty);
    if (!Number.isInteger(qty) || qty < 1) {
      return toast("Số lượng đặt hàng phải là số nguyên dương lớn hơn 0.", "error");
    }

    const line = cart.find(c => c.productId === productId && c.vid === vid);
    const nextQty = (line ? line.quantity : 0) + qty;
    if (nextQty > variant.stock) {
      return toast(`Không thể vượt quá tồn kho hiện có (${variant.stock} chai) của phiên bản này.`, "error");
    }
    if (nextQty > MAX_PER_VARIANT) {
      return toast(`Tối đa ${MAX_PER_VARIANT} chai cho mỗi niên vụ/đơn hàng.`, "error");
    }

    if (line) line.quantity = nextQty;
    else cart.push({ productId, vid, quantity: qty });

    saveCart();
    renderCart();
    toast(`Đã thêm ${product.name} (${variant.label}) vào giỏ.`, "success");
    const qDlg = document.getElementById("quick-dialog");
    if (qDlg.open) qDlg.close();
    document.getElementById("cart-dialog").showModal();
  }

  function computeCartTotals() {
    let subtotal = 0;
    let count = 0;
    cart.forEach(line => {
      const found = findProductAndVariant(line.productId, line.vid);
      if (found) {
        subtotal += found.variant.price * line.quantity;
        count += line.quantity;
      }
    });

    const tier = currentUser && currentUser.role === "customer" ? (currentUser.tier || "standard") : "standard";
    const plan = MEMBERSHIP_PLANS[tier] || MEMBERSHIP_PLANS.standard;
    const tierDiscount = plan.discountPct > 0 ? Math.round(subtotal * plan.discountPct / 100) : 0;

    let voucherDiscount = 0;
    let voucherError = null;
    if (appliedVoucherCode && VOUCHERS[appliedVoucherCode]) {
      const v = VOUCHERS[appliedVoucherCode];
      if (subtotal < v.minOrder) {
        voucherError = `Mã ${v.code} yêu cầu đơn tối thiểu ${money(v.minOrder)}.`;
      } else if (v.onePerAccount && !currentUser) {
        voucherError = `Mã ${v.code} yêu cầu đăng nhập tài khoản (1 lần/tài khoản).`;
      } else if (v.onePerAccount && currentUser && (currentUser.usedVouchers || []).includes(v.code)) {
        voucherError = `Tài khoản của bạn đã sử dụng mã ${v.code} trước đó.`;
      } else {
        voucherDiscount = v.type === "percent"
          ? Math.min(v.maxDiscount, Math.round(subtotal * v.value / 100))
          : v.value;
      }
    }

    const shippingFee = subtotal <= 0 ? 0 : (plan.freeShip || subtotal >= FREE_SHIPPING ? 0 : STANDARD_SHIPPING_FEE);
    const total = Math.max(0, subtotal - tierDiscount - voucherDiscount) + shippingFee;
    return { subtotal, tier, plan, tierDiscount, voucherDiscount, shippingFee, total, count, voucherError };
  }

  function renderCart() {
    if (products.length) {
      cart = cart.filter(line => {
        const f = findProductAndVariant(line.productId, line.vid);
        if (!f || line.quantity <= 0) return false;
        if (f.variant.stock <= 0) return false;
        if (line.quantity > f.variant.stock) line.quantity = f.variant.stock;
        return true;
      });
      saveCart();
    }

    const { subtotal, plan, tierDiscount, voucherDiscount, shippingFee, total, count, voucherError } = computeCartTotals();
    document.getElementById("cart-count").textContent = count;
    const content = document.getElementById("cart-content");

    if (!cart.length) {
      appliedVoucherCode = null;
      content.innerHTML = `<p style="color:var(--muted);font-size:13px;">Giỏ hàng của bạn đang trống.</p>
        <a class="btn" href="#catalog" data-close-dialog>Khám phá hầm rượu</a>`;
      return;
    }

    const leftFree = plan.freeShip ? 0 : Math.max(0, FREE_SHIPPING - subtotal);
    const pct = plan.freeShip ? 100 : Math.min(100, (subtotal / FREE_SHIPPING) * 100);

    const rowsHtml = cart.map(line => {
      const found = findProductAndVariant(line.productId, line.vid);
      if (!found) return "";
      const { product, variant } = found;
      return `<div class="cart-row">
        <div>
          <strong>${escapeHtml(product.name)}</strong>
          <small>${escapeHtml(variant.label)} · Còn ${variant.stock} chai</small>
        </div>
        <div class="qty-box" style="height:28px;">
          <button type="button" style="height:28px;width:26px;" data-cart-delta="-1" data-pid="${escapeHtml(product.id)}" data-vid="${escapeHtml(variant.vid)}">−</button>
          <span style="min-width:26px;text-align:center;font-size:12.5px;font-weight:600;">${line.quantity}</span>
          <button type="button" style="height:28px;width:26px;" data-cart-delta="1" data-pid="${escapeHtml(product.id)}" data-vid="${escapeHtml(variant.vid)}">+</button>
          <button type="button" style="height:28px;width:26px;color:var(--red);" data-cart-remove="${escapeHtml(product.id)}|${escapeHtml(variant.vid)}" aria-label="Xóa">×</button>
        </div>
        <div class="line-total">${money(variant.price * line.quantity)}</div>
      </div>`;
    }).join("");

    content.innerHTML = `${rowsHtml}
      <div class="ship-progress">
        ${plan.freeShip
          ? `<strong>✓ Đặc quyền thành viên ${plan.label}: Miễn phí giao hàng bảo ôn mọi đơn.</strong>`
          : (leftFree
            ? `Mua thêm <strong>${money(leftFree)}</strong> để được miễn phí vận chuyển bảo ôn (hiện tại phí ship ${money(STANDARD_SHIPPING_FEE)}).`
            : "<strong>✓ Đơn hàng đủ điều kiện miễn phí giao hàng bảo ôn.</strong>")}
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      </div>

      <form class="voucher-row" id="voucher-form">
        <input id="voucher-input" type="text" placeholder="Nhập mã giảm giá (WINELINE10, GIFT200)" value="${escapeHtml(appliedVoucherCode || "")}">
        <button class="btn sm outline" type="submit">Áp dụng</button>
        ${appliedVoucherCode ? `<button class="btn sm danger-outline" type="button" id="remove-voucher">Gỡ</button>` : ""}
      </form>
      ${voucherError ? `<div class="field-err" style="margin-bottom:8px;">${escapeHtml(voucherError)}</div>` : ""}
      ${appliedVoucherCode && !voucherError ? `<div class="alert-box success" style="padding:7px 10px;margin-bottom:10px;">Đã áp dụng mã <strong>${escapeHtml(appliedVoucherCode)}</strong> (−${money(voucherDiscount)})</div>` : ""}

      <div class="summary-lines">
        <div class="summary-line"><span>Tạm tính (${count} chai)</span><span>${money(subtotal)}</span></div>
        ${tierDiscount > 0 ? `<div class="summary-line" style="color:var(--wine);"><span>Ưu đãi thành viên ${plan.label} (−${plan.discountPct}%)</span><span>−${money(tierDiscount)}</span></div>` : ""}
        ${voucherDiscount > 0 ? `<div class="summary-line" style="color:var(--green);"><span>Giảm giá mã (${escapeHtml(appliedVoucherCode)})</span><span>−${money(voucherDiscount)}</span></div>` : ""}
        <div class="summary-line"><span>Phí vận chuyển bảo ôn</span><span>${shippingFee === 0 ? "Miễn phí" : money(shippingFee)}</span></div>
        <div class="summary-line total"><span>Tổng thanh toán</span><span>${money(total)}</span></div>
      </div>

      <div style="display:grid;gap:8px;margin-top:12px;">
        <button class="btn block" type="button" id="proceed-checkout">Tiến hành thanh toán →</button>
        <button class="btn outline block" type="button" data-close-dialog>Tiếp tục chọn rượu</button>
      </div>`;
  }

  /* =========================================================================
     CHECKOUT
     ========================================================================= */
  function openCheckout() {
    if (!cart.length) return toast("Giỏ hàng đang trống.", "error");
    pendingBillFile = null;

    const { subtotal, tierDiscount, voucherDiscount, shippingFee, total, count, voucherError } = computeCartTotals();
    if (voucherError) {
      appliedVoucherCode = null;
      renderCart();
    }

    document.getElementById("checkout-content").innerHTML = `
      ${currentUser
        ? `<div class="alert-box success" style="margin-bottom:10px;">Đang đặt hàng với tài khoản <strong>${escapeHtml(currentUser.fullName)}</strong> ${tierBadgeHtml(currentUser)}${currentUser.role === "customer" ? " · Giá trị tiền rượu khi giao thành công sẽ tự động cộng vào tích lũy xét hạng VIP." : ""}</div>`
        : `<div class="alert-box info" style="margin-bottom:10px;">Bạn đang đặt hàng dưới dạng <strong>Khách vãng lai</strong>. <button type="button" class="link-btn" id="co-login-link">Đăng nhập</button> nếu muốn tích lũy chi tiêu lên hạng VIP hoặc dùng mã thành viên WINELINE10.</div>`
      }

      <div class="summary-lines" style="margin-bottom:10px;padding:8px 10px;background:var(--bg);border:1px solid var(--line);border-radius:4px;">
        <div class="summary-line"><span>Tạm tính (${count} chai)</span><span>${money(subtotal)}</span></div>
        ${tierDiscount > 0 ? `<div class="summary-line" style="color:var(--wine);"><span>Ưu đãi hạng thành viên</span><span>−${money(tierDiscount)}</span></div>` : ""}
        ${voucherDiscount > 0 ? `<div class="summary-line" style="color:var(--green);"><span>Mã ưu đãi (${escapeHtml(appliedVoucherCode)})</span><span>−${money(voucherDiscount)}</span></div>` : ""}
        <div class="summary-line"><span>Phí vận chuyển bảo ôn</span><span>${shippingFee === 0 ? "Miễn phí" : money(shippingFee)}</span></div>
        <div class="summary-line total"><span>Tổng cần thanh toán</span><span>${money(total)}</span></div>
      </div>

      <form class="form-grid" id="checkout-form" novalidate>
        <div class="form-row-2">
          <div class="field">
            <label for="co-name">Người nhận hàng <span class="req">*</span></label>
            <input id="co-name" name="name" value="${escapeHtml(currentUser?.fullName || "")}" placeholder="Nguyễn Văn A" required>
          </div>
          <div class="field">
            <label for="co-phone">Số điện thoại nhận hàng <span class="req">*</span></label>
            <input id="co-phone" name="phone" value="${escapeHtml(currentUser?.phone || "")}" ${currentUser ? 'readonly style="background:var(--bg);color:var(--muted);"' : 'placeholder="09xxxxxxxx"'} required>
          </div>
        </div>

        <div class="field">
          <label for="co-address">Địa chỉ giao hàng chi tiết <span class="req">*</span></label>
          <input id="co-address" name="address" value="${escapeHtml(currentUser?.address || "")}" placeholder="Số nhà, đường, phường/xã, quận/huyện, tỉnh/thành..." required>
        </div>

        <div class="field">
          <label>Phương thức thanh toán <span class="req">*</span></label>
          <div class="pay-choice-grid" id="pay-choice-grid">
            <label class="pay-choice active">
              <input type="radio" name="payMethod" value="BANK" checked>
              <div>
                <strong>Chuyển khoản VietQR</strong><br>
                <small style="color:var(--muted);">Tải lên ảnh biên lai đối soát</small>
              </div>
            </label>
            <label class="pay-choice">
              <input type="radio" name="payMethod" value="COD">
              <div>
                <strong>Thanh toán khi nhận hàng (COD)</strong><br>
                <small style="color:var(--muted);">Kiểm tra niêm phong &amp; CCCD 18+</small>
              </div>
            </label>
          </div>
        </div>

        <div id="co-bank-section">
          <div class="alert-box info" style="margin-bottom:8px;">
            <strong>Thông tin chuyển khoản VietQR (Wineline):</strong><br>
            Ngân hàng: <strong>Vietcombank</strong> · STK: <strong>0011 0088 99668</strong> · Chủ TK: <strong>CONG TY TNHH WINELINE</strong><br>
            Số tiền: <strong style="color:var(--wine)">${money(total)}</strong> (${count} sản phẩm) · Nội dung: <strong>WL ${escapeHtml(currentUser?.phone || "DONHANG")}</strong>
          </div>
          <div class="field">
            <label for="co-bill">Tải ảnh biên lai chuyển khoản <span class="req">*</span></label>
            <input id="co-bill" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp">
            <span class="field-hint">Chấp nhận ảnh thật .JPG, .PNG, .WEBP dung lượng ≤ 5MB (được bảo mật riêng tư).</span>
            <div class="field-err" id="co-bill-err"></div>
            <img id="co-bill-preview" class="bill-thumb" hidden alt="Xem trước biên lai">
          </div>
        </div>

        <label class="check-row" style="padding:8px 10px;background:var(--bg);border:1px solid var(--line);border-radius:3px;">
          <input type="checkbox" id="co-age-confirm">
          <span>Tôi cam kết người nhận hàng <strong>đủ 18 tuổi</strong> và sẵn sàng xuất trình CCCD khi shipper giao nhận.</span>
        </label>

        <div class="field-err" id="co-form-err"></div>

        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px;">
          <button class="btn outline" type="button" data-close-dialog>Hủy</button>
          <button class="btn" type="submit">Xác nhận đặt hàng (${money(total)})</button>
        </div>
      </form>
    `;

    document.getElementById("cart-dialog").close();
    document.getElementById("checkout-dialog").showModal();
  }

  /* =========================================================================
     ACCOUNT MODAL (LOGIN / REGISTER / FORGOT / PROFILE / MEMBERSHIP / ORDERS / SECURITY)
     ========================================================================= */
  function renderAccountHeader() {
    const label = document.getElementById("account-label");
    const adminBtn = document.getElementById("admin-trigger");
    if (!currentUser) {
      label.textContent = "Đăng nhập";
      adminBtn.hidden = true;
      return;
    }
    const shortName = currentUser.fullName.split(" ").slice(-1)[0];
    if (currentUser.role === "admin") {
      label.textContent = shortName + " (Admin)";
      adminBtn.hidden = false;
    } else {
      const tierLbl = currentUser.tier && currentUser.tier !== "standard" ? ` · ${MEMBERSHIP_PLANS[currentUser.tier].label}` : "";
      label.textContent = shortName + tierLbl;
      adminBtn.hidden = true;
    }
  }

  function renderAccountModal() {
    const panel = document.getElementById("account-panel");
    renderAccountHeader();

    if (!currentUser) {
      if (!["login", "register", "forgot"].includes(activeAccountTab)) activeAccountTab = "login";
      const ageSaved = readLS(LS_KEYS.age, null);
      const defaultDob = ageSaved && ageSaved.dob ? ageSaved.dob : "";

      panel.innerHTML = `
        <div class="tabs">
          <button type="button" class="tab-btn ${activeAccountTab === "login" ? "active" : ""}" data-acc-tab="login">Đăng nhập</button>
          <button type="button" class="tab-btn ${activeAccountTab === "register" ? "active" : ""}" data-acc-tab="register">Đăng ký mới</button>
          <button type="button" class="tab-btn ${activeAccountTab === "forgot" ? "active" : ""}" data-acc-tab="forgot">Quên mật khẩu</button>
        </div>
        ${activeAccountTab === "login" ? `
          <form class="form-grid" id="login-form" novalidate>
            <div class="field">
              <label for="l-id">Email hoặc Số điện thoại <span class="req">*</span></label>
              <input id="l-id" name="identifier" placeholder="Nhập email hoặc số điện thoại" required>
            </div>
            <div class="field">
              <label for="l-pw">Mật khẩu <span class="req">*</span></label>
              <input id="l-pw" name="password" type="password" placeholder="Nhập mật khẩu" required>
            </div>
            <div class="field-err" id="login-err"></div>
            <button class="btn block" type="submit">Đăng nhập</button>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="field-hint">Nhập sai 5 lần liên tiếp sẽ tự động tạm khóa 60 giây.</span>
              <button type="button" class="link-btn" data-acc-tab="forgot">Quên mật khẩu?</button>
            </div>
          </form>
        ` : activeAccountTab === "register" ? `
          <form class="form-grid" id="register-form" novalidate>
            <div class="field">
              <label for="r-name">Họ và tên <span class="req">*</span></label>
              <input id="r-name" name="fullName" placeholder="Nguyễn Văn A" required>
              <div class="field-err" id="r-name-err"></div>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label for="r-phone">Số điện thoại (Duy nhất) <span class="req">*</span></label>
                <input id="r-phone" name="phone" type="tel" placeholder="09xxxxxxxx" required>
                <div class="field-err" id="r-phone-err"></div>
              </div>
              <div class="field">
                <label for="r-dob">Ngày sinh (≥ 18 tuổi) <span class="req">*</span></label>
                <input id="r-dob" name="dob" type="date" value="${escapeHtml(defaultDob)}" required>
                <div class="field-err" id="r-dob-err"></div>
              </div>
            </div>
            <div class="field">
              <label for="r-email">Email (Duy nhất) <span class="req">*</span></label>
              <input id="r-email" name="email" type="email" placeholder="ban@email.com" required>
              <div class="field-err" id="r-email-err"></div>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label for="r-pw">Mật khẩu <span class="req">*</span></label>
                <input id="r-pw" name="password" type="password" placeholder="VD: Wine2026" required>
                <div class="pw-meter" id="r-pw-meter">
                  <div class="pw-bar"></div><div class="pw-bar"></div><div class="pw-bar"></div><div class="pw-bar"></div>
                </div>
              </div>
              <div class="field">
                <label for="r-pw2">Xác nhận mật khẩu <span class="req">*</span></label>
                <input id="r-pw2" name="password2" type="password" placeholder="Nhập lại mật khẩu" required>
                <div class="field-err" id="r-pw2-err"></div>
              </div>
            </div>
            <div class="pw-rules" id="r-pw-rules">
              <span data-rule="len">• Tối thiểu 8 ký tự</span>
              <span data-rule="upper">• Có chữ in hoa (A-Z)</span>
              <span data-rule="lower">• Có chữ thường (a-z)</span>
              <span data-rule="num">• Có chữ số (0-9)</span>
            </div>
            <div class="field-err" id="r-pw-err"></div>
            <button class="btn block" type="submit">Tạo tài khoản</button>
            <p class="field-hint">Tài khoản mới mặc định ở hạng <strong>Thường</strong>. Bạn có thể nâng hạng VIP hoặc VVIP sau khi đăng nhập.</p>
          </form>
        ` : `
          <div class="alert-box info" style="margin-bottom:10px;">
            Nhập email tài khoản để nhận mã xác thực 6 chữ số (hiệu lực 15 phút), sau đó đặt mật khẩu mới ngay bên dưới.
          </div>
          <form class="form-grid" id="forgot-request-form" novalidate style="margin-bottom:14px;">
            <div class="field">
              <label for="fp-email">Email đăng ký tài khoản <span class="req">*</span></label>
              <input id="fp-email" name="email" type="email" placeholder="ban@email.com" required>
            </div>
            <div class="field-err" id="fp-req-err"></div>
            <div class="alert-box success" id="fp-req-ok" hidden></div>
            <button class="btn sm" type="submit" style="width:fit-content;">Gửi mã khôi phục 6 số</button>
          </form>
          <form class="form-grid" id="forgot-reset-form" novalidate style="padding-top:12px;border-top:1px dashed var(--line);">
            <div class="form-row-2">
              <div class="field">
                <label for="fr-email">Email tài khoản <span class="req">*</span></label>
                <input id="fr-email" name="email" type="email" placeholder="ban@email.com" required>
              </div>
              <div class="field">
                <label for="fr-code">Mã xác thực (6 chữ số) <span class="req">*</span></label>
                <input id="fr-code" name="code" maxlength="6" placeholder="123456" required>
              </div>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label for="fr-pw">Mật khẩu mới <span class="req">*</span></label>
                <input id="fr-pw" name="newPassword" type="password" placeholder="≥ 8 ký tự (Hoa, thường, số)" required>
              </div>
              <div class="field">
                <label for="fr-pw2">Nhập lại mật khẩu mới <span class="req">*</span></label>
                <input id="fr-pw2" name="newPassword2" type="password" required>
              </div>
            </div>
            <div class="field-err" id="fr-err"></div>
            <button class="btn block" type="submit">Xác nhận đặt lại mật khẩu</button>
          </form>
        `}
      `;
      return;
    }

    const isCustomer = currentUser.role === "customer";
    const validTabs = isCustomer ? ["profile", "membership", "orders", "security"] : ["profile", "security"];
    if (!validTabs.includes(activeAccountTab)) activeAccountTab = "profile";
    const activeOrdersCount = myOrders.filter(o => ["Chờ xác nhận", "Đã xác nhận", "Đang giao"].includes(o.status)).length;
    const tier = currentUser.tier || "standard";
    const spent = currentUser.totalWineSpent || 0;
    const vipPct = Math.min(100, Math.round((spent / VIP_AUTO_SPEND_THRESHOLD) * 100));

    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;padding:8px 10px;background:var(--bg);border:1px solid var(--line);border-radius:4px;">
        <div>
          <strong>${escapeHtml(currentUser.fullName)}</strong> · <span style="font-size:12px;color:var(--muted);">${escapeHtml(currentUser.email)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          ${tierBadgeHtml(currentUser)}
          ${currentUser.role === "admin" ? `<button type="button" class="btn sm" id="switch-to-admin">Mở Cổng Quản Trị</button>` : ""}
        </div>
      </div>

      <div class="tabs">
        <button type="button" class="tab-btn ${activeAccountTab === "profile" ? "active" : ""}" data-acc-tab="profile">Hồ sơ cá nhân</button>
        ${isCustomer ? `<button type="button" class="tab-btn ${activeAccountTab === "membership" ? "active" : ""}" data-acc-tab="membership">Hạng VIP / VVIP</button>` : ""}
        ${isCustomer ? `<button type="button" class="tab-btn ${activeAccountTab === "orders" ? "active" : ""}" data-acc-tab="orders">Đơn hàng (${myOrders.length})</button>` : ""}
        <button type="button" class="tab-btn ${activeAccountTab === "security" ? "active" : ""}" data-acc-tab="security">Bảo mật &amp; Xóa TK</button>
      </div>

      ${activeAccountTab === "profile" ? `
        <form class="form-grid" id="profile-form" novalidate>
          <div class="field">
            <label for="p-email">Email định danh (Không thể đổi)</label>
            <input id="p-email" value="${escapeHtml(currentUser.email)}" readonly style="background:var(--bg);color:var(--muted);">
          </div>
          <div class="form-row-2">
            <div class="field">
              <label for="p-name">Họ và tên <span class="req">*</span></label>
              <input id="p-name" name="fullName" value="${escapeHtml(currentUser.fullName)}" required>
            </div>
            <div class="field">
              <label for="p-phone">Số điện thoại (Duy nhất) <span class="req">*</span></label>
              <input id="p-phone" name="phone" value="${escapeHtml(currentUser.phone)}" required>
            </div>
          </div>
          <div class="field">
            <label for="p-address">Địa chỉ giao hàng mặc định</label>
            <input id="p-address" name="address" value="${escapeHtml(currentUser.address || "")}" placeholder="Số nhà, đường, quận/huyện, thành phố">
          </div>
          <div class="field-err" id="profile-err"></div>
          <div style="display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap;margin-top:4px;">
            <button class="btn" type="submit">Lưu thay đổi</button>
            <button class="btn outline" type="button" id="logout-btn">Đăng xuất</button>
          </div>
        </form>
      ` : ""}

      ${activeAccountTab === "membership" && isCustomer ? `
        <div class="alert-box info" style="margin-bottom:10px;">
          <strong>Tiến độ tích lũy chi tiêu mua rượu (Đơn đã giao, không tính phí ship):</strong> ${money(spent)} / ${money(VIP_AUTO_SPEND_THRESHOLD)}<br>
          <div class="progress-track" style="margin:6px 0;"><div class="progress-fill" style="width:${vipPct}%"></div></div>
          <small>• Đạt từ <strong>30.000.000₫</strong> tiền mua rượu đã giao: hệ thống tự động nâng từ <strong>Thường → VIP</strong>.<br>
          • <strong>Lưu ý:</strong> Tích lũy mua rượu chỉ nâng tối đa lên VIP; hạng VVIP chỉ đạt được khi mua gói VVIP.</small>
        </div>

        <div class="tier-cards">
          <div class="tier-card ${tier === "standard" ? "current" : ""}">
            <div>
              <span class="tier-badge standard">Thường</span>
              <h4>0₫</h4>
              <ul>
                <li>Mặc định khi đăng ký mới</li>
                <li>Mua sắm toàn bộ danh mục</li>
                <li>Miễn phí ship đơn từ 2.000.000₫</li>
              </ul>
            </div>
            <button type="button" class="btn sm outline" disabled>${tier === "standard" ? "Hạng hiện tại" : "Đã vượt hạng"}</button>
          </div>

          <div class="tier-card ${tier === "vip" ? "current" : ""}">
            <div>
              <span class="tier-badge vip">VIP</span>
              <h4>5.000.000₫ <small style="font-size:11px;font-weight:400;">hoặc tích lũy 30tr</small></h4>
              <ul>
                <li><strong>Giảm trực tiếp 8%</strong> mọi đơn hàng</li>
                <li><strong>Miễn phí vận chuyển</strong> mọi đơn</li>
                <li>Tự động đạt khi mua rượu ≥ 30tr</li>
              </ul>
            </div>
            ${tier === "vip"
              ? `<button type="button" class="btn sm outline" disabled>Hạng hiện tại</button>`
              : (tier === "vvip"
                ? `<button type="button" class="btn sm outline" disabled>Đã ở hạng cao hơn</button>`
                : `<button type="button" class="btn sm" data-select-plan="vip">Mua gói VIP</button>`)}
          </div>

          <div class="tier-card ${tier === "vvip" ? "current" : ""}">
            <div>
              <span class="tier-badge vvip">VVIP</span>
              <h4>20.000.000₫ <small style="font-size:11px;font-weight:400;">chỉ mua gói</small></h4>
              <ul>
                <li><strong>Giảm trực tiếp 15%</strong> mọi đơn hàng</li>
                <li><strong>Miễn phí vận chuyển</strong> hỏa tốc</li>
                <li>Ưu tiên đặt trước niên vụ giới hạn</li>
              </ul>
            </div>
            ${tier === "vvip"
              ? `<button type="button" class="btn sm outline" disabled>Hạng hiện tại</button>`
              : `<button type="button" class="btn sm gold" data-select-plan="vvip">Mua gói VVIP</button>`}
          </div>
        </div>

        <div id="membership-buy-box" hidden style="margin-top:10px;padding:12px;border:1px solid var(--wine);border-radius:4px;background:#FCF8F5;">
          <h4 id="mb-title" style="margin:0 0 6px;color:var(--wine);font-size:14px;">Đăng ký mua gói thành viên</h4>
          <div class="alert-box info" id="mb-bank-info" style="margin-bottom:8px;"></div>
          <form class="form-grid" id="membership-upgrade-form" novalidate>
            <input type="hidden" id="mb-target-tier" name="targetTier">
            <div class="field">
              <label for="mb-bill">Tải ảnh biên lai chuyển khoản gói thành viên <span class="req">*</span></label>
              <input id="mb-bill" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp">
              <span class="field-hint">Chấp nhận ảnh thật .JPG, .PNG, .WEBP ≤ 5MB. Quản trị viên sẽ duyệt sau khi đối soát.</span>
              <div class="field-err" id="mb-err"></div>
              <img id="mb-bill-preview" class="bill-thumb" hidden alt="Xem trước biên lai gói">
            </div>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              <button type="button" class="btn sm outline" id="mb-cancel">Đóng</button>
              <button type="submit" class="btn sm">Gửi yêu cầu nâng hạng</button>
            </div>
          </form>
        </div>

        ${myUpgradeReqs.length ? `
          <div style="margin-top:12px;">
            <strong style="font-size:12.5px;color:var(--ink);">Lịch sử yêu cầu mua gói nâng hạng:</strong>
            ${myUpgradeReqs.map(req => `
              <div class="order-card" style="margin-top:6px;">
                <div class="order-top">
                  <strong>Gói ${escapeHtml(MEMBERSHIP_PLANS[req.target_tier]?.label || req.target_tier)} (${money(req.amount)})</strong>
                  <span class="status-pill ${req.status === "approved" ? "delivered" : (req.status === "rejected" ? "rejected" : "pending")}">
                    ${req.status === "approved" ? "Đã duyệt" : (req.status === "rejected" ? "Từ chối" : "Chờ Admin duyệt")}
                  </span>
                </div>
                <div style="font-size:11.5px;color:var(--muted);">Ngày gửi: ${new Date(req.created_at).toLocaleString("vi-VN")}</div>
                ${req.bill_url ? `<img class="bill-thumb" src="${escapeHtml(req.bill_url)}" alt="Biên lai gói ${escapeHtml(req.id)}">` : ""}
              </div>
            `).join("")}
          </div>
        ` : ""}
      ` : ""}

      ${activeAccountTab === "orders" && isCustomer ? `
        ${!myOrders.length ? `<p style="color:var(--muted);font-size:13px;">Bạn chưa có đơn hàng nào.</p>` : myOrders.map(o => `
          <div class="order-card">
            <div class="order-top">
              <strong>Mã đơn: ${escapeHtml(o.code)} (${escapeHtml(o.pay_method || "BANK")})</strong>
              <span class="status-pill ${o.status === "Đã giao" ? "delivered" : (o.status === "Đang giao" ? "shipping" : (o.status === "Đã xác nhận" ? "confirmed" : (o.status === "Chờ xác nhận" ? "pending" : "cancelled")))}">${escapeHtml(o.status)}</span>
            </div>
            <div style="font-size:12px;color:var(--muted);margin-bottom:6px;">
              Ngày đặt: ${new Date(o.created_at).toLocaleString("vi-VN")} · SĐT: ${escapeHtml(o.phone)} · Giao tới: ${escapeHtml(o.address)}
            </div>
            <div style="font-size:12px;margin-bottom:6px;">
              ${(o.items || []).map(it => `• ${escapeHtml(it.name)} (${escapeHtml(it.variant_label)}) × ${it.quantity} — <strong>${money(it.price * it.quantity)}</strong>`).join("<br>")}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--line);">
              <span style="font-size:12.5px;">
                Tổng: <strong style="color:var(--wine)">${money(o.total)}</strong>
                ${o.shipping_fee ? ` (gồm ship ${money(o.shipping_fee)})` : " (Miễn ship)"}
                ${o.tier_discount ? ` · Ưu đãi hạng −${money(o.tier_discount)}` : ""}
                ${o.voucher ? ` · Mã ${escapeHtml(o.voucher)}` : ""}
              </span>
              ${o.status === "Chờ xác nhận"
                ? `<button class="btn sm danger-outline" type="button" data-cancel-order="${escapeHtml(o.code)}">Hủy đơn &amp; Hoàn kho</button>`
                : (o.status === "Đã hủy" ? `<span style="font-size:11px;color:var(--green);">✓ Đã hoàn kho</span>` : `<span style="font-size:11px;color:var(--muted);">Đang xử lý giao nhận</span>`)}
            </div>
            ${o.bill_url ? `<img class="bill-thumb" src="${escapeHtml(o.bill_url)}" alt="Biên lai đơn ${escapeHtml(o.code)}">` : ""}
          </div>
        `).join("")}
      ` : ""}

      ${activeAccountTab === "security" ? `
        <form class="form-grid" id="password-form" novalidate>
          <div class="field">
            <label for="pw-old">Mật khẩu hiện tại <span class="req">*</span></label>
            <input id="pw-old" name="oldPassword" type="password" required>
          </div>
          <div class="form-row-2">
            <div class="field">
              <label for="pw-new">Mật khẩu mới <span class="req">*</span></label>
              <input id="pw-new" name="newPassword" type="password" placeholder="Tối thiểu 8 ký tự (Hoa, thường, số)" required>
            </div>
            <div class="field">
              <label for="pw-new2">Nhập lại mật khẩu mới <span class="req">*</span></label>
              <input id="pw-new2" name="newPassword2" type="password" required>
            </div>
          </div>
          <div class="field-err" id="pw-change-err"></div>
          <button class="btn" type="submit" style="width:fit-content;">Cập nhật mật khẩu</button>
        </form>

        ${currentUser.role !== "admin" ? `
          <div class="danger-zone">
            <h4>Xóa tài khoản vĩnh viễn &amp; Giải phóng SĐT</h4>
            <p>Khi xóa tài khoản, số điện thoại <strong>${escapeHtml(currentUser.phone)}</strong> và email <strong>${escapeHtml(currentUser.email)}</strong> sẽ lập tức được giải phóng.</p>
            ${activeOrdersCount > 0
              ? `<div class="alert-box error" style="margin-bottom:0;"><strong>Bị chặn xóa:</strong> Bạn đang có ${activeOrdersCount} đơn hàng chưa hoàn tất (Chờ xác nhận / Đã xác nhận / Đang giao).</div>`
              : `<form class="form-grid" id="delete-account-form" novalidate>
                  <div class="form-row-2">
                    <div class="field">
                      <label for="del-pw">Nhập mật khẩu xác nhận <span class="req">*</span></label>
                      <input id="del-pw" name="password" type="password" required>
                    </div>
                    <div class="field">
                      <label for="del-confirm">Gõ chính xác chữ <code>XOA</code> <span class="req">*</span></label>
                      <input id="del-confirm" name="confirmText" placeholder="XOA" required>
                    </div>
                  </div>
                  <div class="field-err" id="del-err"></div>
                  <button class="btn danger sm" type="submit" style="width:fit-content;">Xác nhận xóa tài khoản</button>
                </form>`
            }
          </div>
        ` : `<div class="alert-box info" style="margin-top:12px;">Tài khoản Quản trị hệ thống không thể tự xóa trực tiếp tại giao diện cửa hàng.</div>`}
      ` : ""}
    `;
  }

  function updatePasswordStrengthUI(val) {
    const res = evaluatePassword(val);
    const bars = document.querySelectorAll("#r-pw-meter .pw-bar");
    bars.forEach((b, idx) => {
      b.className = "pw-bar";
      if (val.length > 0 && idx < res.score) {
        b.classList.add(res.score <= 1 ? "on-weak" : res.score <= 3 ? "on-mid" : "on-strong");
      }
    });
    const rules = document.querySelectorAll("#r-pw-rules [data-rule]");
    rules.forEach(sp => {
      sp.classList.toggle("pass", Boolean(res.checks[sp.dataset.rule]));
    });
  }

  /* =========================================================================
     ADMIN PORTAL (WITH FULL PRODUCT/VARIANT CRUD & AUDIT LOGS)
     ========================================================================= */
  async function openAdminPortal() {
    if (!currentUser || currentUser.role !== "admin") {
      return toast("Chỉ tài khoản Quản trị (Admin) mới được phép truy cập.", "error");
    }
    try {
      await Promise.all([loadAdminDashboard(), loadProducts()]);
      renderAdminModal();
      const dlg = document.getElementById("admin-dialog");
      if (!dlg.open) dlg.showModal();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function renderAdminModal() {
    const panel = document.getElementById("admin-panel");
    const { orders, memberships, users, tickets, auditLogs } = adminData;
    const deliveredRevenue = orders.filter(o => o.status === "Đã giao").reduce((s, o) => s + (o.total || 0), 0);
    const pendingOrders = orders.filter(o => o.status === "Chờ xác nhận").length;
    const pendingUpgrades = memberships.filter(m => m.status === "pending").length;
    const openTickets = tickets.filter(t => t.status === "open").length;
    const editProd = editingProductId ? products.find(p => p.id === editingProductId) : null;

    panel.innerHTML = `
      <div class="tabs">
        <button type="button" class="tab-btn ${activeAdminTab === "overview" ? "active" : ""}" data-admin-tab="overview">Tổng quan</button>
        <button type="button" class="tab-btn ${activeAdminTab === "orders" ? "active" : ""}" data-admin-tab="orders">Đơn hàng (${orders.length})</button>
        <button type="button" class="tab-btn ${activeAdminTab === "memberships" ? "active" : ""}" data-admin-tab="memberships">Duyệt VIP/VVIP (${pendingUpgrades})</button>
        <button type="button" class="tab-btn ${activeAdminTab === "inventory" ? "active" : ""}" data-admin-tab="inventory">Sản phẩm &amp; Kho (${products.length})</button>
        <button type="button" class="tab-btn ${activeAdminTab === "users" ? "active" : ""}" data-admin-tab="users">Khách hàng (${users.length})</button>
        <button type="button" class="tab-btn ${activeAdminTab === "supports" ? "active" : ""}" data-admin-tab="supports">Hỗ trợ (${openTickets})</button>
        <button type="button" class="tab-btn ${activeAdminTab === "audit" ? "active" : ""}" data-admin-tab="audit">Nhật ký (${auditLogs.length})</button>
      </div>

      ${activeAdminTab === "overview" ? `
        <div class="kpi-grid">
          <div class="kpi-card"><span>Doanh thu đã giao</span><strong>${money(deliveredRevenue)}</strong></div>
          <div class="kpi-card"><span>Đơn chờ xác nhận</span><strong>${pendingOrders}</strong></div>
          <div class="kpi-card"><span>Yêu cầu VIP/VVIP chờ</span><strong>${pendingUpgrades}</strong></div>
          <div class="kpi-card"><span>Yêu cầu hỗ trợ mở</span><strong>${openTickets}</strong></div>
        </div>
        <div class="alert-box info">
          <strong>Quy tắc bảo mật &amp; nghiệp vụ đang hoạt động:</strong><br>
          • Ảnh biên lai được lưu riêng tư trong <code>private_uploads/bills</code>, chỉ Admin và chủ đơn mới có quyền truy cập.<br>
          • Đơn chuyển sang <strong>Đã giao</strong> sẽ tự động cộng tiền rượu (không gồm phí ship) vào tích lũy khách hàng và tự nâng <strong>Thường → VIP</strong> khi đạt 30.000.000₫ (không bao giờ tự nâng VVIP).<br>
          • Mọi thao tác quản trị đều được ghi nhận vào tab <strong>Nhật ký</strong> (Audit Logs).
        </div>
      ` : ""}

      ${activeAdminTab === "orders" ? `
        ${!orders.length ? `<p style="color:var(--muted);font-size:13px;">Chưa có đơn hàng nào.</p>` : `
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead><tr><th>Mã đơn &amp; Thời gian</th><th>Người nhận</th><th>Sản phẩm</th><th>Tổng &amp; Ship</th><th>Biên lai</th><th>Trạng thái</th></tr></thead>
              <tbody>
                ${orders.map(o => {
                  const allowedOpts = ORDER_TRANSITIONS[o.status] || [o.status];
                  return `<tr>
                    <td><strong>${escapeHtml(o.code)}</strong><br><small style="color:var(--muted)">${new Date(o.created_at).toLocaleString("vi-VN")}</small><br><small>${escapeHtml(o.pay_method)}</small></td>
                    <td><strong>${escapeHtml(o.recipient)}</strong><br><small>${escapeHtml(o.phone)}</small><br><small style="color:var(--muted)">${escapeHtml(o.address)}</small></td>
                    <td>${(o.items || []).map(it => `• ${escapeHtml(it.name)} (${escapeHtml(it.variant_label)}) ×${it.quantity}`).join("<br>")}</td>
                    <td><strong style="color:var(--wine)">${money(o.total)}</strong><br><small style="color:var(--muted)">Ship: ${o.shipping_fee ? money(o.shipping_fee) : "0₫"}</small></td>
                    <td>${o.bill_url ? `<a href="${escapeHtml(o.bill_url)}" target="_blank" rel="noopener"><img class="bill-thumb" style="margin:0;max-height:54px;" src="${escapeHtml(o.bill_url)}" alt="Biên lai"></a>` : `<small style="color:var(--muted)">COD / Không có</small>`}</td>
                    <td>
                      <select class="inline-input" data-admin-order-status="${escapeHtml(o.code)}" ${allowedOpts.length <= 1 ? "disabled" : ""}>
                        ${allowedOpts.map(st => `<option value="${escapeHtml(st)}" ${st === o.status ? "selected" : ""}>${escapeHtml(st)}</option>`).join("")}
                      </select>
                    </td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        `}
      ` : ""}

      ${activeAdminTab === "memberships" ? `
        ${!memberships.length ? `<p style="color:var(--muted);font-size:13px;">Chưa có yêu cầu mua gói VIP / VVIP nào.</p>` : `
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead><tr><th>Mã YC</th><th>Khách hàng</th><th>Gói đăng ký</th><th>Biên lai</th><th>Trạng thái / Thao tác</th></tr></thead>
              <tbody>
                ${memberships.map(m => `
                  <tr>
                    <td><strong>${escapeHtml(m.id)}</strong><br><small>${new Date(m.created_at).toLocaleString("vi-VN")}</small></td>
                    <td><strong>${escapeHtml(m.user_name || m.user_id)}</strong><br><small>${escapeHtml(m.user_phone || "")}</small></td>
                    <td><span class="tier-badge ${escapeHtml(m.target_tier)}">${escapeHtml(MEMBERSHIP_PLANS[m.target_tier]?.label || m.target_tier)}</span><br><strong>${money(m.amount)}</strong></td>
                    <td>${m.bill_url ? `<a href="${escapeHtml(m.bill_url)}" target="_blank" rel="noopener"><img class="bill-thumb" style="margin:0;max-height:54px;" src="${escapeHtml(m.bill_url)}" alt="Biên lai"></a>` : "—"}</td>
                    <td>
                      ${m.status === "pending"
                        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="btn sm" data-approve-mb="${escapeHtml(m.id)}">Duyệt</button>
                            <button type="button" class="btn sm danger-outline" data-reject-mb="${escapeHtml(m.id)}">Từ chối</button>
                           </div>`
                        : `<span class="status-pill ${m.status === "approved" ? "delivered" : "rejected"}">${m.status === "approved" ? "Đã duyệt" : "Đã từ chối"}</span>`}
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        `}
      ` : ""}

      ${activeAdminTab === "inventory" ? `
        <details class="admin-form-box" ${editProd ? "open" : ""}>
          <summary>${editProd ? `Đang sửa sản phẩm: ${escapeHtml(editProd.name)}` : "+ Thêm sản phẩm rượu mới vào danh mục"}</summary>
          <form class="form-grid" id="admin-product-form" novalidate>
            <input type="hidden" name="editId" value="${escapeHtml(editProd?.id || "")}">
            <div class="form-row-2">
              <div class="field">
                <label>Tên chai rượu <span class="req">*</span></label>
                <input name="name" value="${escapeHtml(editProd?.name || "")}" placeholder="VD: Château Margaux Premier Grand Cru" required>
              </div>
              <div class="field">
                <label>Nhà sản xuất <span class="req">*</span></label>
                <input name="producer" value="${escapeHtml(editProd?.producer || "")}" placeholder="VD: Château Margaux" required>
              </div>
            </div>
            <div class="form-row-3">
              <div class="field">
                <label>Loại rượu</label>
                <select name="type">
                  ${CATEGORIES.filter(c => c !== "Tất cả").map(c => `<option value="${escapeHtml(c)}" ${editProd?.type === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                </select>
              </div>
              <div class="field">
                <label>Quốc gia</label>
                <input name="country" value="${escapeHtml(editProd?.country || "Pháp")}" required>
              </div>
              <div class="field">
                <label>Vùng trồng</label>
                <input name="region" value="${escapeHtml(editProd?.region || "Bordeaux, Pháp")}" required>
              </div>
            </div>
            <div class="form-row-3">
              <div class="field">
                <label>Giống nho / Nguyên liệu</label>
                <input name="grape" value="${escapeHtml(editProd?.grape || "Cabernet Sauvignon")}" required>
              </div>
              <div class="field">
                <label>Nồng độ (% ABV)</label>
                <input name="abv" type="number" step="0.5" value="${editProd?.abv ?? 13.5}" required>
              </div>
              <div class="field">
                <label>Dung tích (ml)</label>
                <input name="size" type="number" value="${editProd?.size ?? 750}" required>
              </div>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label>Nhiệt độ phục vụ</label>
                <input name="temperature" value="${escapeHtml(editProd?.temperature || "16–18°C")}">
              </div>
              <div class="field">
                <label>Kết hợp ẩm thực</label>
                <input name="pairing" value="${escapeHtml(editProd?.pairing || "Thịt đỏ, phô mai ủ lâu")}">
              </div>
            </div>
            <div class="field">
              <label>Mô tả hương vị</label>
              <textarea name="story" rows="2">${escapeHtml(editProd?.story || "")}</textarea>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label>Ảnh chai rượu (JPG/PNG/WEBP ≤ 5MB)</label>
                <input name="imageFile" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp">
              </div>
              <div class="field" style="justify-content:center;">
                <label class="check-row"><input type="checkbox" name="hasGiftBox" ${editProd?.hasGiftBox ? "checked" : ""}> Có phiên bản hộp quà</label>
                <label class="check-row"><input type="checkbox" name="featured" ${editProd?.featured ? "checked" : ""}> Hiển thị nổi bật</label>
              </div>
            </div>
            ${!editProd ? `
              <div style="border-top:1px dashed var(--line);padding-top:8px;">
                <strong style="font-size:12px;color:var(--wine);">Phiên bản / Niên vụ mặc định ban đầu:</strong>
                <div class="form-row-3" style="margin-top:6px;">
                  <div class="field"><label>Tên phiên bản *</label><input name="variantLabel" value="Niên vụ 2020 (Chai tiêu chuẩn)" required></div>
                  <div class="field"><label>Giá bán (VNĐ) *</label><input name="price" type="number" min="50000" step="10000" value="1850000" required></div>
                  <div class="field"><label>Tồn kho *</label><input name="stock" type="number" min="0" value="10" required></div>
                </div>
              </div>
            ` : ""}
            <div class="field-err" id="admin-prod-err"></div>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              ${editProd ? `<button type="button" class="btn sm outline" id="admin-cancel-edit-prod">Hủy sửa</button>` : ""}
              <button type="submit" class="btn sm">${editProd ? "Lưu thông tin sản phẩm" : "Tạo sản phẩm mới"}</button>
            </div>
          </form>
        </details>

        <div style="overflow-x:auto;">
          <table class="data-table">
            <thead><tr><th>Sản phẩm</th><th>Phiên bản / Niên vụ</th><th>Giá bán (VNĐ)</th><th>Tồn kho</th><th>Thao tác</th></tr></thead>
            <tbody>
              ${products.map(p => p.variants.map((v, idx) => `
                <tr>
                  ${idx === 0 ? `<td rowspan="${p.variants.length + 1}" style="vertical-align:top;">
                    <strong>${escapeHtml(p.name)}</strong><br>
                    <small style="color:var(--muted)">${escapeHtml(p.type)} · ${escapeHtml(p.country)}</small>
                    <div style="display:flex;gap:4px;margin-top:6px;flex-wrap:wrap;">
                      <button type="button" class="btn sm outline" style="height:24px;padding:0 8px;font-size:11px;" data-edit-product="${escapeHtml(p.id)}">Sửa SP</button>
                      <button type="button" class="btn sm danger-outline" style="height:24px;padding:0 8px;font-size:11px;" data-delete-product="${escapeHtml(p.id)}">Xóa SP</button>
                    </div>
                  </td>` : ""}
                  <td><input class="inline-input" style="width:170px;" data-v-label="${escapeHtml(v.vid)}" value="${escapeHtml(v.label)}"></td>
                  <td><input class="inline-input" style="width:105px;" type="number" min="50000" step="10000" data-v-price="${escapeHtml(v.vid)}" value="${v.price}"></td>
                  <td><input class="inline-input" style="width:65px;" type="number" min="0" data-v-stock="${escapeHtml(v.vid)}" value="${v.stock}"></td>
                  <td>
                    <div style="display:flex;gap:4px;">
                      <button type="button" class="btn sm" style="height:26px;padding:0 8px;font-size:11px;" data-save-variant="${escapeHtml(v.vid)}">Lưu</button>
                      ${p.variants.length > 1 ? `<button type="button" class="btn sm danger-outline" style="height:26px;padding:0 7px;font-size:11px;" data-delete-variant="${escapeHtml(v.vid)}">×</button>` : ""}
                    </div>
                  </td>
                </tr>
              `).join("") + `
                <tr style="background:#FBF7F2;">
                  <td colspan="4">
                    <form class="add-variant-form" data-add-variant-for="${escapeHtml(p.id)}" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                      <input class="inline-input" name="label" placeholder="+ Thêm niên vụ/hộp quà mới" style="width:175px;" required>
                      <input class="inline-input" name="vintage" type="number" placeholder="Năm" style="width:70px;">
                      <input class="inline-input" name="price" type="number" min="50000" step="10000" placeholder="Giá (VNĐ)" style="width:105px;" required>
                      <input class="inline-input" name="stock" type="number" min="0" placeholder="Kho" value="5" style="width:60px;" required>
                      <button type="submit" class="btn sm outline" style="height:26px;padding:0 8px;font-size:11px;">+ Thêm</button>
                    </form>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : ""}

      ${activeAdminTab === "users" ? `
        <div style="overflow-x:auto;">
          <table class="data-table">
            <thead><tr><th>Mã</th><th>Họ tên &amp; Email</th><th>SĐT</th><th>Vai trò / Hạng</th><th>Tích lũy mua rượu</th></tr></thead>
            <tbody>
              ${users.map(u => `
                <tr>
                  <td><code>${escapeHtml(u.id)}</code></td>
                  <td><strong>${escapeHtml(u.full_name)}</strong><br><small>${escapeHtml(u.email)}</small></td>
                  <td>${escapeHtml(u.phone)}</td>
                  <td>${tierBadgeHtml({ role: u.role, tier: u.tier })}</td>
                  <td>${u.role === "customer" ? `<strong>${money(u.total_wine_spent || 0)}</strong>` : "—"}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      ` : ""}

      ${activeAdminTab === "supports" ? `
        ${!tickets.length ? `<p style="color:var(--muted);font-size:13px;">Chưa có yêu cầu hỗ trợ nào.</p>` : `
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead><tr><th>Mã</th><th>Khách hàng</th><th>Chủ đề &amp; Nội dung</th><th>Trạng thái</th></tr></thead>
              <tbody>
                ${tickets.map(t => `
                  <tr>
                    <td><strong>${escapeHtml(t.id)}</strong><br><small>${new Date(t.created_at).toLocaleString("vi-VN")}</small></td>
                    <td><strong>${escapeHtml(t.name)}</strong><br><small>${escapeHtml(t.phone)} · ${escapeHtml(t.email)}</small></td>
                    <td><strong>${escapeHtml(t.subject)}</strong><br><small>${escapeHtml(t.message)}</small></td>
                    <td>
                      ${t.status === "open"
                        ? `<button type="button" class="btn sm" data-resolve-ticket="${escapeHtml(t.id)}">Đánh dấu đã xử lý</button>`
                        : `<span class="status-pill delivered">Đã xử lý</span>`}
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        `}
      ` : ""}

      ${activeAdminTab === "audit" ? `
        ${!auditLogs.length ? `<p style="color:var(--muted);font-size:13px;">Chưa có nhật ký nào.</p>` : `
          <div style="overflow-x:auto;">
            <table class="data-table">
              <thead><tr><th>Thời gian</th><th>Người thực hiện</th><th>Hành động</th><th>Đối tượng &amp; Chi tiết</th><th>IP</th></tr></thead>
              <tbody>
                ${auditLogs.map(a => `
                  <tr>
                    <td><small>${new Date(a.created_at).toLocaleString("vi-VN")}</small></td>
                    <td><small>${escapeHtml(a.actor_email || "system")}</small></td>
                    <td><span class="audit-badge">${escapeHtml(a.action)}</span></td>
                    <td><strong>${escapeHtml(a.target || "—")}</strong>${a.details ? `<br><small style="color:var(--muted)">${escapeHtml(a.details)}</small>` : ""}</td>
                    <td><small>${escapeHtml(a.ip || "—")}</small></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        `}
      ` : ""}
    `;
  }

  /* =========================================================================
     SUPPORT DIALOG & AGE GATE
     ========================================================================= */
  function openSupportDialog() {
    document.getElementById("support-panel").innerHTML = `
      <div class="alert-box info" style="margin-bottom:10px;">
        Đội ngũ Sommelier &amp; CSKH Wineline phản hồi trong 15 phút (08:30 – 21:30 hằng ngày). Hotline: <strong>0946 698 008</strong>.
      </div>
      <form class="form-grid" id="support-form" novalidate>
        <div class="form-row-2">
          <div class="field">
            <label for="sp-name">Họ và tên <span class="req">*</span></label>
            <input id="sp-name" name="name" value="${escapeHtml(currentUser?.fullName || "")}" required>
          </div>
          <div class="field">
            <label for="sp-phone">Số điện thoại <span class="req">*</span></label>
            <input id="sp-phone" name="phone" value="${escapeHtml(currentUser?.phone || "")}" required>
          </div>
        </div>
        <div class="form-row-2">
          <div class="field">
            <label for="sp-email">Email <span class="req">*</span></label>
            <input id="sp-email" name="email" type="email" value="${escapeHtml(currentUser?.email || "")}" required>
          </div>
          <div class="field">
            <label for="sp-subject">Chủ đề cần hỗ trợ</label>
            <select id="sp-subject" name="subject">
              <option value="Tư vấn chọn rượu / ghép món">Tư vấn chọn rượu / ghép món</option>
              <option value="Quà tặng doanh nghiệp & Xuất VAT">Quà tặng doanh nghiệp &amp; Xuất VAT</option>
              <option value="Kiểm tra đơn hàng & Giao nhận">Kiểm tra đơn hàng &amp; Giao nhận</option>
              <option value="Gói thành viên VIP / VVIP">Gói thành viên VIP / VVIP</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="sp-msg">Nội dung chi tiết <span class="req">*</span></label>
          <textarea id="sp-msg" name="message" rows="3" placeholder="Mô tả nhu cầu của bạn (ngân sách, dịp tặng, số lượng...)" required></textarea>
        </div>
        <div class="field-err" id="sp-err"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="btn outline" data-close-dialog>Đóng</button>
          <button type="submit" class="btn">Gửi yêu cầu hỗ trợ</button>
        </div>
      </form>
    `;
    document.getElementById("support-dialog").showModal();
  }

  function initAgeGate() {
    const daySel = document.getElementById("age-day");
    const monthSel = document.getElementById("age-month");
    const yearSel = document.getElementById("age-year");
    const nowYear = new Date().getFullYear();

    daySel.innerHTML = `<option value="">Ngày</option>` + Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
    monthSel.innerHTML = `<option value="">Tháng</option>` + Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">Tháng ${i + 1}</option>`).join("");
    yearSel.innerHTML = `<option value="">Năm</option>` + Array.from({ length: 100 }, (_, i) => `<option value="${nowYear - i}">${nowYear - i}</option>`).join("");

    const saved = readLS(LS_KEYS.age, null);
    if (!saved || !saved.verified) {
      const dlg = document.getElementById("age-dialog");
      dlg.showModal();
      dlg.addEventListener("cancel", e => e.preventDefault());
    }
  }

  function resetAllFilters() {
    activeCategory = "Tất cả";
    document.getElementById("site-search").value = "";
    document.getElementById("country-filter").value = "all";
    document.getElementById("price-filter").value = "all";
    document.getElementById("abv-filter").value = "all";
    document.getElementById("filter-instock").checked = false;
    document.getElementById("filter-gift").checked = false;
    document.getElementById("filter-sale").checked = false;
    document.getElementById("sort-filter").value = "featured";
    renderCatalog();
  }

  /* =========================================================================
     GLOBAL EVENT DELEGATION
     ========================================================================= */
  document.addEventListener("click", async e => {
    const closeBtn = e.target.closest("[data-close-dialog]");
    if (closeBtn) {
      const dlg = closeBtn.closest("dialog");
      if (dlg && dlg.id !== "age-dialog") dlg.close();
      return;
    }

    const viewEl = e.target.closest("[data-view]");
    if (viewEl) {
      openQuickView(viewEl.dataset.view);
      return;
    }

    const varBtn = e.target.closest("[data-select-variant]");
    if (varBtn) {
      quickState.vid = varBtn.dataset.selectVariant;
      renderQuickViewContent();
      return;
    }

    const qAdd = e.target.closest("[data-quick-add]");
    if (qAdd) {
      addToCart(qAdd.dataset.quickAdd, qAdd.dataset.vid, 1);
      return;
    }

    if (e.target.id === "qv-minus" || e.target.id === "qv-plus") {
      const inp = document.getElementById("qv-qty");
      if (!inp) return;
      const cur = parseInt(inp.value, 10) || 1;
      const max = parseInt(inp.max, 10) || 1;
      inp.value = e.target.id === "qv-plus" ? Math.min(max, cur + 1) : Math.max(1, cur - 1);
      return;
    }

    if (e.target.id === "qv-add") {
      const inp = document.getElementById("qv-qty");
      addToCart(quickState.productId, quickState.vid, parseInt(inp?.value || "1", 10));
      return;
    }

    if (e.target.closest("[data-open-cart]")) {
      renderCart();
      document.getElementById("cart-dialog").showModal();
      return;
    }

    const deltaBtn = e.target.closest("[data-cart-delta]");
    if (deltaBtn) {
      const pid = deltaBtn.dataset.pid;
      const vid = deltaBtn.dataset.vid;
      const delta = parseInt(deltaBtn.dataset.cartDelta, 10);
      const line = cart.find(c => c.productId === pid && c.vid === vid);
      const found = findProductAndVariant(pid, vid);
      if (!line || !found) return;
      const nextQty = line.quantity + delta;
      if (nextQty <= 0) {
        cart = cart.filter(c => !(c.productId === pid && c.vid === vid));
      } else if (nextQty > found.variant.stock) {
        return toast(`Không thể vượt quá tồn kho (${found.variant.stock} chai).`, "error");
      } else if (nextQty > MAX_PER_VARIANT) {
        return toast(`Tối đa ${MAX_PER_VARIANT} chai/niên vụ/đơn.`, "error");
      } else {
        line.quantity = nextQty;
      }
      saveCart();
      renderCart();
      return;
    }

    const remBtn = e.target.closest("[data-cart-remove]");
    if (remBtn) {
      const [pid, vid] = remBtn.dataset.cartRemove.split("|");
      cart = cart.filter(c => !(c.productId === pid && c.vid === vid));
      saveCart();
      renderCart();
      return;
    }

    if (e.target.id === "remove-voucher") {
      appliedVoucherCode = null;
      renderCart();
      toast("Đã gỡ mã giảm giá.");
      return;
    }

    if (e.target.id === "proceed-checkout") {
      openCheckout();
      return;
    }

    if (e.target.id === "co-login-link") {
      document.getElementById("checkout-dialog").close();
      activeAccountTab = "login";
      renderAccountModal();
      document.getElementById("account-dialog").showModal();
      return;
    }

    const catBtn = e.target.closest("[data-category]");
    if (catBtn) {
      activeCategory = catBtn.dataset.category;
      renderCatalog();
      return;
    }

    const quickCat = e.target.closest("[data-quick-cat]");
    if (quickCat) {
      activeCategory = quickCat.dataset.quickCat;
      document.getElementById("filter-gift").checked = false;
      renderCatalog();
      document.getElementById("catalog").scrollIntoView({ behavior: "smooth" });
      return;
    }

    if (e.target.id === "nav-gift-filter" || e.target.id === "hero-gift-btn") {
      resetAllFilters();
      document.getElementById("filter-gift").checked = true;
      renderCatalog();
      document.getElementById("catalog").scrollIntoView({ behavior: "smooth" });
      return;
    }

    const giftPreset = e.target.closest("[data-preset-gift]");
    if (giftPreset) {
      resetAllFilters();
      document.getElementById("price-filter").value = giftPreset.dataset.presetGift;
      renderCatalog();
      document.getElementById("catalog").scrollIntoView({ behavior: "smooth" });
      return;
    }

    if (e.target.id === "reset-filters" || e.target.id === "empty-reset") {
      resetAllFilters();
      return;
    }

    if (e.target.closest("#account-trigger")) {
      await loadMe();
      renderAccountModal();
      document.getElementById("account-dialog").showModal();
      return;
    }

    if (e.target.closest("#footer-vip-link")) {
      e.preventDefault();
      await loadMe();
      activeAccountTab = currentUser ? "membership" : "login";
      renderAccountModal();
      document.getElementById("account-dialog").showModal();
      return;
    }

    if (e.target.closest("#support-trigger") || e.target.closest("#footer-support-link")) {
      e.preventDefault();
      openSupportDialog();
      return;
    }

    if (e.target.closest("#admin-trigger") || e.target.id === "switch-to-admin") {
      const accDlg = document.getElementById("account-dialog");
      if (accDlg.open) accDlg.close();
      await openAdminPortal();
      return;
    }

    const accTab = e.target.closest("[data-acc-tab]");
    if (accTab) {
      activeAccountTab = accTab.dataset.accTab;
      if (currentUser && (activeAccountTab === "orders" || activeAccountTab === "membership")) {
        await loadMe();
      }
      renderAccountModal();
      return;
    }

    const planBtn = e.target.closest("[data-select-plan]");
    if (planBtn) {
      const tier = planBtn.dataset.selectPlan;
      const plan = MEMBERSHIP_PLANS[tier];
      if (!plan) return;
      pendingMemberBillFile = null;
      document.getElementById("mb-target-tier").value = tier;
      document.getElementById("mb-title").textContent = `Đăng ký mua gói thành viên ${plan.label} (${money(plan.price)})`;
      document.getElementById("mb-bank-info").innerHTML = `
        Ngân hàng: <strong>Vietcombank</strong> · STK: <strong>0011 0088 99668</strong> · Chủ TK: <strong>CONG TY TNHH WINELINE</strong><br>
        Số tiền: <strong style="color:var(--wine)">${money(plan.price)}</strong> · Nội dung: <strong>NANGHANG ${plan.label} ${escapeHtml(currentUser?.phone || "")}</strong>
      `;
      document.getElementById("mb-err").textContent = "";
      document.getElementById("mb-bill").value = "";
      document.getElementById("mb-bill-preview").hidden = true;
      document.getElementById("membership-buy-box").hidden = false;
      return;
    }

    if (e.target.id === "mb-cancel") {
      document.getElementById("membership-buy-box").hidden = true;
      return;
    }

    if (e.target.id === "logout-btn") {
      try {
        await api("/api/auth/logout", { method: "POST" });
        currentUser = null;
        myOrders = [];
        myUpgradeReqs = [];
        appliedVoucherCode = null;
        activeAccountTab = "login";
        renderAccountModal();
        renderCart();
        toast("Đã đăng xuất an toàn.");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const cancelOrderBtn = e.target.closest("[data-cancel-order]");
    if (cancelOrderBtn) {
      const code = cancelOrderBtn.dataset.cancelOrder;
      try {
        await api(`/api/orders/${encodeURIComponent(code)}/cancel`, { method: "POST" });
        await Promise.all([loadProducts(), loadCustomerData()]);
        renderAccountModal();
        toast(`Đã hủy đơn ${code} và tự động hoàn tồn kho.`, "success");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const adminTab = e.target.closest("[data-admin-tab]");
    if (adminTab) {
      activeAdminTab = adminTab.dataset.adminTab;
      editingProductId = null;
      await Promise.all([loadAdminDashboard(), loadProducts()]);
      renderAdminModal();
      return;
    }

    const approveMb = e.target.closest("[data-approve-mb]");
    if (approveMb) {
      try {
        await api(`/api/admin/memberships/${encodeURIComponent(approveMb.dataset.approveMb)}`, {
          method: "PATCH",
          body: JSON.stringify({ decision: "approved" })
        });
        await loadAdminDashboard();
        renderAdminModal();
        toast("Đã duyệt nâng hạng thành viên thành công.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const rejectMb = e.target.closest("[data-reject-mb]");
    if (rejectMb) {
      try {
        await api(`/api/admin/memberships/${encodeURIComponent(rejectMb.dataset.rejectMb)}`, {
          method: "PATCH",
          body: JSON.stringify({ decision: "rejected" })
        });
        await loadAdminDashboard();
        renderAdminModal();
        toast("Đã từ chối yêu cầu nâng hạng.");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const resolveTk = e.target.closest("[data-resolve-ticket]");
    if (resolveTk) {
      try {
        await api(`/api/admin/supports/${encodeURIComponent(resolveTk.dataset.resolveTicket)}/resolve`, { method: "PATCH" });
        await loadAdminDashboard();
        renderAdminModal();
        toast("Đã đánh dấu yêu cầu hỗ trợ hoàn tất.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const editProdBtn = e.target.closest("[data-edit-product]");
    if (editProdBtn) {
      editingProductId = editProdBtn.dataset.editProduct;
      renderAdminModal();
      return;
    }

    if (e.target.id === "admin-cancel-edit-prod") {
      editingProductId = null;
      renderAdminModal();
      return;
    }

    const delProdBtn = e.target.closest("[data-delete-product]");
    if (delProdBtn) {
      const id = delProdBtn.dataset.deleteProduct;
      if (!window.confirm("Bạn chắc chắn muốn xóa sản phẩm này khỏi danh mục?")) return;
      try {
        await api(`/api/admin/products/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (editingProductId === id) editingProductId = null;
        await Promise.all([loadProducts(), loadAdminDashboard()]);
        renderAdminModal();
        toast("Đã xóa sản phẩm thành công.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const saveVarBtn = e.target.closest("[data-save-variant]");
    if (saveVarBtn) {
      const vid = saveVarBtn.dataset.saveVariant;
      const label = document.querySelector(`[data-v-label="${CSS.escape(vid)}"]`)?.value;
      const price = Number(document.querySelector(`[data-v-price="${CSS.escape(vid)}"]`)?.value);
      const stock = Number(document.querySelector(`[data-v-stock="${CSS.escape(vid)}"]`)?.value);
      try {
        await api(`/api/admin/variants/${encodeURIComponent(vid)}`, {
          method: "PATCH",
          body: JSON.stringify({ label, price, stock })
        });
        await Promise.all([loadProducts(), loadAdminDashboard()]);
        renderAdminModal();
        toast("Đã cập nhật phiên bản & tồn kho.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    const delVarBtn = e.target.closest("[data-delete-variant]");
    if (delVarBtn) {
      const vid = delVarBtn.dataset.deleteVariant;
      if (!window.confirm("Xóa phiên bản/niên vụ này?")) return;
      try {
        await api(`/api/admin/variants/${encodeURIComponent(vid)}`, { method: "DELETE" });
        await Promise.all([loadProducts(), loadAdminDashboard()]);
        renderAdminModal();
        toast("Đã xóa phiên bản thành công.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }

    if (e.target.id === "age-under") {
      document.getElementById("age-error").textContent = "Wineline không phục vụ đồ uống có cồn cho người dưới 18 tuổi theo Nghị định 24/2020/NĐ-CP.";
    }
  });

  /* ---------------- CHANGE & INPUT EVENTS ---------------- */
  document.addEventListener("input", e => {
    if (e.target.id === "site-search") renderCatalog();
    if (e.target.id === "r-pw") updatePasswordStrengthUI(e.target.value);
  });

  document.addEventListener("change", async e => {
    if (["country-filter", "price-filter", "abv-filter", "filter-instock", "filter-gift", "filter-sale", "sort-filter"].includes(e.target.id)) {
      renderCatalog();
      return;
    }

    if (e.target.name === "payMethod") {
      const isBank = e.target.value === "BANK";
      document.getElementById("co-bank-section").hidden = !isBank;
      document.querySelectorAll("#pay-choice-grid .pay-choice").forEach(lbl => {
        lbl.classList.toggle("active", lbl.querySelector("input").checked);
      });
      return;
    }

    if (e.target.id === "co-bill") {
      const file = e.target.files?.[0];
      const errEl = document.getElementById("co-bill-err");
      const prevEl = document.getElementById("co-bill-preview");
      const chk = validateReceiptFile(file);
      if (!chk.ok) {
        pendingBillFile = null;
        e.target.value = "";
        errEl.textContent = chk.error;
        prevEl.hidden = true;
        return;
      }
      errEl.textContent = "";
      pendingBillFile = file;
      prevEl.src = URL.createObjectURL(file);
      prevEl.hidden = false;
      return;
    }

    if (e.target.id === "mb-bill") {
      const file = e.target.files?.[0];
      const errEl = document.getElementById("mb-err");
      const prevEl = document.getElementById("mb-bill-preview");
      const chk = validateReceiptFile(file);
      if (!chk.ok) {
        pendingMemberBillFile = null;
        e.target.value = "";
        errEl.textContent = chk.error;
        prevEl.hidden = true;
        return;
      }
      errEl.textContent = "";
      pendingMemberBillFile = file;
      prevEl.src = URL.createObjectURL(file);
      prevEl.hidden = false;
      return;
    }

    const orderStatusSel = e.target.closest("[data-admin-order-status]");
    if (orderStatusSel) {
      const code = orderStatusSel.dataset.adminOrderStatus;
      const status = orderStatusSel.value;
      try {
        const res = await api(`/api/admin/orders/${encodeURIComponent(code)}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status })
        });
        await Promise.all([loadAdminDashboard(), loadProducts()]);
        renderAdminModal();
        toast(
          res.autoUpgradedToVip
            ? `Đã cập nhật đơn ${code} → ${status}. Khách hàng đã tự động lên hạng VIP!`
            : `Đã cập nhật trạng thái đơn ${code} → ${status}.`,
          "success"
        );
      } catch (err) {
        toast(err.message, "error");
        await loadAdminDashboard();
        renderAdminModal();
      }
    }
  });

  /* ---------------- SUBMIT EVENTS ---------------- */
  document.addEventListener("submit", async e => {
    const form = e.target;

    if (form.id === "age-form") {
      e.preventDefault();
      const d = document.getElementById("age-day").value;
      const m = document.getElementById("age-month").value;
      const y = document.getElementById("age-year").value;
      const err = document.getElementById("age-error");
      if (!d || !m || !y) {
        err.textContent = "Vui lòng chọn đầy đủ Ngày, Tháng, Năm sinh.";
        return;
      }
      const res = calculateAge(y, m, d);
      if (!res.valid) {
        err.textContent = res.error;
        return;
      }
      writeLS(LS_KEYS.age, { verified: true, dob: res.iso });
      document.getElementById("age-dialog").close();
      toast(`Xác minh thành công (${res.age} tuổi). Chào mừng đến với Wineline!`, "success");
      return;
    }

    if (form.id === "voucher-form") {
      e.preventDefault();
      const code = (document.getElementById("voucher-input").value || "").trim().toUpperCase();
      if (!code) return;
      if (!VOUCHERS[code]) {
        return toast(`Mã ưu đãi "${code}" không tồn tại.`, "error");
      }
      appliedVoucherCode = code;
      renderCart();
      return;
    }

    if (form.id === "checkout-form") {
      e.preventDefault();
      const errEl = document.getElementById("co-form-err");
      errEl.textContent = "";

      const nameChk = validateName(form.name.value);
      if (!nameChk.ok) { errEl.textContent = nameChk.error; return; }
      const phoneChk = validatePhone(form.phone.value);
      if (!phoneChk.ok) { errEl.textContent = phoneChk.error; return; }
      const address = form.address.value.trim();
      if (address.length < 10) { errEl.textContent = "Địa chỉ giao hàng phải tối thiểu 10 ký tự."; return; }
      if (!document.getElementById("co-age-confirm").checked) {
        errEl.textContent = "Vui lòng xác nhận cam kết người nhận đủ 18 tuổi.";
        return;
      }
      const payMethod = form.payMethod.value;
      if (payMethod === "BANK" && !pendingBillFile) {
        errEl.textContent = "Vui lòng tải lên ảnh biên lai chuyển khoản.";
        return;
      }

      const fd = new FormData();
      fd.append("name", nameChk.value);
      fd.append("phone", phoneChk.value);
      fd.append("address", address);
      fd.append("payMethod", payMethod);
      if (appliedVoucherCode) fd.append("voucher", appliedVoucherCode);
      fd.append("items", JSON.stringify(cart.map(c => ({ vid: c.vid, quantity: c.quantity }))));
      if (payMethod === "BANK" && pendingBillFile) fd.append("bill", pendingBillFile);

      try {
        const res = await api("/api/orders", { method: "POST", body: fd });
        cart = [];
        appliedVoucherCode = null;
        pendingBillFile = null;
        saveCart();
        document.getElementById("checkout-dialog").close();
        await Promise.all([loadProducts(), loadMe()]);
        toast(`Đặt hàng thành công! Mã đơn ${res.order.code} — Tổng ${money(res.order.total)}.`, "success");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "login-form") {
      e.preventDefault();
      const errEl = document.getElementById("login-err");
      errEl.textContent = "";
      try {
        await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({
            identifier: form.identifier.value.trim(),
            password: form.password.value
          })
        });
        await loadMe();
        activeAccountTab = "profile";
        renderAccountModal();
        renderCart();
        toast(`Chào mừng quay lại, ${currentUser.fullName}!`, "success");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "register-form") {
      e.preventDefault();
      ["r-name-err", "r-phone-err", "r-dob-err", "r-email-err", "r-pw-err", "r-pw2-err"].forEach(id => {
        document.getElementById(id).textContent = "";
      });
      const nChk = validateName(form.fullName.value);
      const pChk = validatePhone(form.phone.value);
      const dChk = validateDobString(form.dob.value);
      const eChk = validateEmail(form.email.value);
      const pwChk = evaluatePassword(form.password.value);

      let valid = true;
      if (!nChk.ok) { document.getElementById("r-name-err").textContent = nChk.error; valid = false; }
      if (!pChk.ok) { document.getElementById("r-phone-err").textContent = pChk.error; valid = false; }
      if (!dChk.ok) { document.getElementById("r-dob-err").textContent = dChk.error; valid = false; }
      if (!eChk.ok) { document.getElementById("r-email-err").textContent = eChk.error; valid = false; }
      if (!pwChk.ok) { document.getElementById("r-pw-err").textContent = "Mật khẩu phải từ 8 ký tự, gồm chữ hoa, chữ thường và chữ số."; valid = false; }
      if (form.password.value !== form.password2.value) {
        document.getElementById("r-pw2-err").textContent = "Mật khẩu xác nhận không khớp.";
        valid = false;
      }
      if (!valid) return;

      try {
        await api("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({
            fullName: nChk.value,
            phone: pChk.value,
            email: eChk.value,
            dob: dChk.value,
            password: form.password.value
          })
        });
        await loadMe();
        activeAccountTab = "profile";
        renderAccountModal();
        renderCart();
        toast("Đăng ký tài khoản thành công!", "success");
      } catch (err) {
        document.getElementById("r-pw-err").textContent = err.message;
      }
      return;
    }

    if (form.id === "forgot-request-form") {
      e.preventDefault();
      const errEl = document.getElementById("fp-req-err");
      const okEl = document.getElementById("fp-req-ok");
      errEl.textContent = "";
      okEl.hidden = true;
      const eChk = validateEmail(form.email.value);
      if (!eChk.ok) { errEl.textContent = eChk.error; return; }
      try {
        const res = await api("/api/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({ email: eChk.value })
        });
        okEl.innerHTML = escapeHtml(res.message) + (res.devResetCode ? `<br><strong>[DEV] Mã xác thực của bạn: <code>${escapeHtml(res.devResetCode)}</code></strong>` : "");
        okEl.hidden = false;
        const frEmail = document.getElementById("fr-email");
        if (frEmail) frEmail.value = eChk.value;
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "forgot-reset-form") {
      e.preventDefault();
      const errEl = document.getElementById("fr-err");
      errEl.textContent = "";
      if (form.newPassword.value !== form.newPassword2.value) {
        errEl.textContent = "Mật khẩu xác nhận không khớp.";
        return;
      }
      try {
        const res = await api("/api/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({
            email: form.email.value.trim(),
            code: form.code.value.trim(),
            newPassword: form.newPassword.value
          })
        });
        toast(res.message, "success");
        activeAccountTab = "login";
        renderAccountModal();
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "profile-form") {
      e.preventDefault();
      const errEl = document.getElementById("profile-err");
      errEl.textContent = "";
      try {
        const res = await api("/api/auth/profile", {
          method: "PATCH",
          body: JSON.stringify({
            fullName: form.fullName.value,
            phone: form.phone.value,
            address: form.address.value
          })
        });
        currentUser = res.user;
        renderAccountModal();
        toast("Đã cập nhật hồ sơ cá nhân.", "success");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "membership-upgrade-form") {
      e.preventDefault();
      const errEl = document.getElementById("mb-err");
      errEl.textContent = "";
      if (!pendingMemberBillFile) {
        errEl.textContent = "Vui lòng tải ảnh biên lai chuyển khoản.";
        return;
      }
      const fd = new FormData();
      fd.append("targetTier", form.targetTier.value);
      fd.append("bill", pendingMemberBillFile);
      try {
        await api("/api/memberships/upgrade", { method: "POST", body: fd });
        pendingMemberBillFile = null;
        await loadCustomerData();
        renderAccountModal();
        toast("Đã gửi yêu cầu nâng hạng. Quản trị viên sẽ duyệt sớm!", "success");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "password-form") {
      e.preventDefault();
      const errEl = document.getElementById("pw-change-err");
      errEl.textContent = "";
      if (form.newPassword.value !== form.newPassword2.value) {
        errEl.textContent = "Mật khẩu mới nhập lại không khớp.";
        return;
      }
      try {
        await api("/api/auth/password", {
          method: "PATCH",
          body: JSON.stringify({
            oldPassword: form.oldPassword.value,
            newPassword: form.newPassword.value
          })
        });
        form.reset();
        toast("Đã đổi mật khẩu thành công.", "success");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "delete-account-form") {
      e.preventDefault();
      const errEl = document.getElementById("del-err");
      errEl.textContent = "";
      try {
        await api("/api/auth/account", {
          method: "DELETE",
          body: JSON.stringify({
            password: form.password.value,
            confirmText: form.confirmText.value
          })
        });
        currentUser = null;
        myOrders = [];
        myUpgradeReqs = [];
        activeAccountTab = "login";
        renderAccountModal();
        renderCart();
        toast("Đã xóa tài khoản vĩnh viễn và giải phóng thông tin.");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "support-form") {
      e.preventDefault();
      const errEl = document.getElementById("sp-err");
      errEl.textContent = "";
      try {
        const res = await api("/api/supports", {
          method: "POST",
          body: JSON.stringify({
            name: form.name.value,
            phone: form.phone.value,
            email: form.email.value,
            subject: form.subject.value,
            message: form.message.value
          })
        });
        document.getElementById("support-dialog").close();
        toast(`Đã gửi yêu cầu hỗ trợ (${res.id}). Cảm ơn bạn!`, "success");
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.id === "admin-product-form") {
      e.preventDefault();
      const errEl = document.getElementById("admin-prod-err");
      errEl.textContent = "";
      const editId = form.editId.value;
      const fd = new FormData(form);
      fd.set("hasGiftBox", form.hasGiftBox.checked ? "true" : "false");
      fd.set("featured", form.featured.checked ? "true" : "false");
      try {
        if (editId) {
          await api(`/api/admin/products/${encodeURIComponent(editId)}`, { method: "PATCH", body: fd });
          editingProductId = null;
          toast("Đã cập nhật thông tin sản phẩm.", "success");
        } else {
          await api("/api/admin/products", { method: "POST", body: fd });
          toast("Đã thêm sản phẩm mới vào danh mục.", "success");
        }
        await Promise.all([loadProducts(), loadAdminDashboard()]);
        renderAdminModal();
      } catch (err) {
        errEl.textContent = err.message;
      }
      return;
    }

    if (form.classList.contains("add-variant-form")) {
      e.preventDefault();
      const pid = form.dataset.addVariantFor;
      try {
        await api(`/api/admin/products/${encodeURIComponent(pid)}/variants`, {
          method: "POST",
          body: JSON.stringify({
            label: form.label.value,
            vintage: form.vintage.value || null,
            price: Number(form.price.value),
            stock: Number(form.stock.value)
          })
        });
        await Promise.all([loadProducts(), loadAdminDashboard()]);
        renderAdminModal();
        toast("Đã thêm phiên bản / niên vụ mới.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    }
  });

  /* =========================================================================
     BOOTSTRAP
     ========================================================================= */
  async function init() {
    initAgeGate();
    await Promise.all([loadProducts(), loadMe()]);
  }

  init().catch(err => {
    console.error("Init error:", err);
    toast("Không thể tải dữ liệu từ máy chủ.", "error");
  });
})();
