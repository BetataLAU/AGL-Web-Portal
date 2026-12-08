const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../../db/database');
const router = express.Router();
const { requireAuth, requireRole } = require('./middleware');
const { resolvePermissions, resolveNavPermissions, writeAuditLog } = require('./helpers');

// ===== 試錯上限（防暴力破解） =====
const MAX_FAILED_ATTEMPTS = 5;   // 連續錯誤 5 次
const LOCK_DURATION_MS = 15 * 60 * 1000; // 鎖定 15 分鐘

// ===== 登入系統：Auth API =====
// POST /api/auth/login → { companyCode, userId, password }
// userId 可填 User ID 或登記 Email（不分大小寫）
// 流程：companyCode → companies 表找 company_code → users 表找 (company_id, user_id 或 email) → 檢查鎖定/啟用 → bcrypt 驗證密碼 → 建立 session
router.post('/login', (req, res) => {
  const companyCode = String(req.body.companyCode || '').trim().toUpperCase();
  const userId = String(req.body.userId || '').trim();
  const password = String(req.body.password || '');

  if (!companyCode || !userId || !password) {
    return res.status(400).json({ error: '請填寫 Company ID、User ID（或 Email）與密碼' });
  }

  // 1. 依 company_code 找公司
  db.get("SELECT id, name FROM companies WHERE company_code = ?", [companyCode], (err, company) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!company) {
      return res.status(401).json({ error: 'Company ID、帳號或密碼錯誤' });
    }

    // 2. 依 (company_id, user_id) 找使用者；找不到再比對同公司的 Email（兩者都不分大小寫）
    db.get(
      "SELECT * FROM users WHERE company_id = ? AND (LOWER(user_id) = LOWER(?) OR LOWER(IFNULL(email, '')) = LOWER(?))",
      [company.id, userId, userId],
      (err2, user) => {
        if (err2) return res.status(500).json({ error: err2.message });
        if (!user) {
          return res.status(401).json({ error: 'Company ID、帳號或密碼錯誤' });
        }
        if (!user.is_active) {
          return res.status(403).json({ error: '此帳號已被停用，請聯絡管理員' });
        }

        const now = Date.now();

        // 3. 檢查帳號鎖定（試錯上限）
        if (user.locked_until) {
          const lockedUntil = new Date(user.locked_until).getTime();
          if (lockedUntil > now) {
            const remainingMin = Math.ceil((lockedUntil - now) / 60000);
            return res.status(423).json({
              error: `嘗試次數過多，帳號已鎖定。請於 ${remainingMin} 分鐘後再試，或聯絡管理員重設密碼。`
            });
          }
          // 鎖定期已過 → 自動清除鎖定狀態
          db.run(
            "UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?",
            [user.id],
            () => {}
          );
          user.failed_attempts = 0;
          user.locked_until = null;
        }

        // 4. bcrypt 驗證密碼
        bcrypt.compare(password, user.password_hash, (bcryptErr, match) => {
          if (bcryptErr) return res.status(500).json({ error: bcryptErr.message });

          if (!match) {
            // ===== 密碼錯誤：累計失敗次數 =====
            const newAttempts = Number(user.failed_attempts || 0) + 1;
            if (newAttempts >= MAX_FAILED_ATTEMPTS) {
              // 達到上限 → 鎖定帳號，清除計數（下次錯誤會重新計）
              const lockedUntil = new Date(now + LOCK_DURATION_MS).toISOString();
              db.run(
                "UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?",
                [lockedUntil, user.id],
                (updErr) => {
                  if (updErr) return res.status(500).json({ error: updErr.message });
                  return res.status(423).json({
                    error: `密碼錯誤 ${MAX_FAILED_ATTEMPTS} 次，帳號已鎖定 15 分鐘。`
                  });
                }
              );
              return;
            }
            // 未達上限 → 記錄失敗次數，回傳剩餘次數提示
            db.run(
              "UPDATE users SET failed_attempts = ? WHERE id = ?",
              [newAttempts, user.id],
              (updErr) => {
                if (updErr) return res.status(500).json({ error: updErr.message });
                const remaining = MAX_FAILED_ATTEMPTS - newAttempts;
                return res.status(401).json({
                  error: `Company ID、帳號或密碼錯誤（剩餘嘗試次數：${remaining}）`
                });
              }
            );
            return;
          }

          // ===== 密碼正確：清除失敗計數與鎖定，紀錄上次登入時間 =====
          db.run(
            "UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = CURRENT_TIMESTAMP WHERE id = ?",
            [user.id],
            (resetErr) => {
              if (resetErr) return res.status(500).json({ error: resetErr.message });

              // 5. 建立 session（含細粒度權限＋目錄權限）
              req.session.user = {
                id: user.id,
                company_id: user.company_id,
                company_code: companyCode,
                company_name: company.name,
                user_id: user.user_id,
                email: user.email || null,
                display_name: user.display_name || user.user_id,
                role: user.role,
                permissions: resolvePermissions(user),
                nav_permissions: resolveNavPermissions(user)
              };

              res.json({
                success: true,
                user: req.session.user
              });
            }
          );
        });
      }
    );
  });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});

// GET /api/auth/me → 目前登入者資訊（未登入回 401）
router.get('/me', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ error: '未登入' });
  }
  res.json({ user: req.session.user });
});

// ===== 側邊欄導航排序：合法 key 驗證 =====
// 目錄項目有兩種形式：
//   1) 站內錨點：#section-xxx（例：#section-orders）
//   2) 獨立頁面連結：xxx.html（例：sli-eli-layout.html / users.html）
// 注意：頁面連結必須一併允許，否則存入時會被過濾掉，
//       前端套用排序時該項目會浮回最上方（使用者會覺得「位置沒被記住」）。
const NAV_KEY_MAX_LEN = 100;
const MAX_ORDER_ITEMS = 20;
const NAV_ANCHOR_RE = /^#section-[A-Za-z0-9_-]+$/;
const NAV_PAGE_RE = /^[A-Za-z0-9_-]+\.html$/;

function sanitizeNavOrder(rawOrder) {
  const seen = new Set();
  const clean = [];
  rawOrder.forEach(item => {
    const key = String(item).trim();
    if (!key || key.length > NAV_KEY_MAX_LEN) return;
    if (!NAV_ANCHOR_RE.test(key) && !NAV_PAGE_RE.test(key)) return;
    if (seen.has(key)) return;
    seen.add(key);
    clean.push(key);
  });
  return clean;
}

// GET /api/auth/me/nav-order → 讀取目前登入者的側邊欄導航排序（伺服器端持久化）
router.get('/me/nav-order', requireAuth, (req, res) => {
  const userId = req.session.user.id;
  db.get("SELECT sidebar_nav_order FROM users WHERE id = ?", [userId], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    let order = [];
    if (row && row.sidebar_nav_order) {
      try {
        const parsed = JSON.parse(row.sidebar_nav_order);
        if (Array.isArray(parsed)) order = parsed;
      } catch (e) { /* ignore */ }
    }
    res.json({ order });
  });
});

// PUT /api/auth/me/nav-order → 儲存目前登入者的側邊欄導航排序（重啟伺服器 / 換瀏覽器後仍保留）
router.put('/me/nav-order', requireAuth, (req, res) => {
  const userId = req.session.user.id;
  const order = req.body.order;
  if (!Array.isArray(order)) {
    return res.status(400).json({ error: '排序格式不正確（需為陣列）' });
  }
  if (order.length > MAX_ORDER_ITEMS) {
    return res.status(400).json({ error: '排序項目過多' });
  }
  // 驗證並清理每個項目（僅允許合法目錄 key，且去重）
  const cleanOrder = sanitizeNavOrder(order);
  const storeValue = JSON.stringify(cleanOrder);

  db.run(
    "UPDATE users SET sidebar_nav_order = ? WHERE id = ?",
    [storeValue, userId],
    (updErr) => {
      if (updErr) return res.status(500).json({ error: updErr.message });
      if (req.session.user) req.session.user.sidebar_nav_order = storeValue;
      res.json({ success: true, order: cleanOrder });
    }
  );
});

// 解析 sidebar_bg_url 欄位內容（相容純 URL 舊資料與 JSON 新格式）
function parseSidebarBg(raw) {
  if (!raw) return { bgUrl: '', scale: 1, posX: 0, posY: 0 };
  // 舊格式：純 URL 字串（data: 或 http）
  if (typeof raw === 'string' && (raw.startsWith('data:') || /^https?:\/\//i.test(raw))) {
    return { bgUrl: raw, scale: 1, posX: 0, posY: 0 };
  }
  // 新格式：JSON 字串
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.url) {
      return {
        bgUrl: parsed.url,
        scale: Number.isFinite(Number(parsed.scale)) ? Number(parsed.scale) : 1,
        posX: Number.isFinite(Number(parsed.posX)) ? Number(parsed.posX) : 0,
        posY: Number.isFinite(Number(parsed.posY)) ? Number(parsed.posY) : 0
      };
    }
  } catch (e) { /* ignore */ }
  return { bgUrl: raw, scale: 1, posX: 0, posY: 0 };
}

// GET /api/auth/me/sidebar-bg → 讀取目前登入者的登入卡背景圖（伺服器端持久化）
router.get('/me/sidebar-bg', requireAuth, (req, res) => {
  const userId = req.session.user.id;
  db.get("SELECT sidebar_bg_url FROM users WHERE id = ?", [userId], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(parseSidebarBg(row && row.sidebar_bg_url));
  });
});

// PUT /api/auth/me/sidebar-bg → 儲存目前登入者的登入卡背景圖（重啟伺服器後仍保留）
// 接收：{ bgUrl, scale, posX, posY }
//   bgUrl 支援 data:image/... 或 http(s)://...；空字串 = 移除背景圖
//   scale 縮放倍率（0.5 ~ 5）；posX/posY 位移像素
router.put('/me/sidebar-bg', requireAuth, (req, res) => {
  const userId = req.session.user.id;
  const bgUrl = String(req.body.bgUrl || '').trim();
  const MAX_BG_LENGTH = 2 * 1024 * 1024; // 限制 2MB 內，避免資料庫膨脹

  // 驗證格式
  if (bgUrl !== '') {
    const isDataUrl = /^data:image\/[a-zA-Z0-9.+_-]+;base64,/.test(bgUrl);
    const isHttp = /^https?:\/\//i.test(bgUrl);
    if (!isDataUrl && !isHttp) {
      return res.status(400).json({ error: '背景圖格式不正確（僅支援 data:image 或 http/https 網址）' });
    }
    if (bgUrl.length > MAX_BG_LENGTH) {
      return res.status(400).json({ error: '背景圖過大（上限 2MB），請改用較小的圖片' });
    }
  }

  // 解析調整參數（有限範圍，避免異常值）
  let scale = Number(req.body.scale);
  if (!Number.isFinite(scale)) scale = 1;
  scale = Math.min(5, Math.max(0.5, scale));

  let posX = Number(req.body.posX);
  if (!Number.isFinite(posX)) posX = 0;
  posX = Math.min(1000, Math.max(-1000, posX));

  let posY = Number(req.body.posY);
  if (!Number.isFinite(posY)) posY = 0;
  posY = Math.min(1000, Math.max(-1000, posY));

  // 組裝儲存內容（純 URL 舊格式相容性：無調整參數時存純字串）
  let storeValue = null;
  if (bgUrl !== '') {
    storeValue = (scale === 1 && posX === 0 && posY === 0)
      ? bgUrl  // 無調整 → 存純 URL，維持與舊資料相容
      : JSON.stringify({ url: bgUrl, scale, posX, posY });
  }

  db.run(
    "UPDATE users SET sidebar_bg_url = ? WHERE id = ?",
    [storeValue, userId],
    (updErr) => {
      if (updErr) return res.status(500).json({ error: updErr.message });
      // 同步更新 session 中的快取，讓 /api/auth/me 也能拿到最新值
      if (req.session.user) req.session.user.sidebar_bg_url = storeValue || null;
      res.json({ success: true, bgUrl, scale: scale === 1 ? 1 : scale, posX, posY });
    }
  );
});

// PUT /api/auth/me/password → 使用者自己修改密碼（需登入，驗證舊密碼）
router.put('/me/password', requireAuth, (req, res) => {
  const currentPassword = String(req.body.current_password || '');
  const newPassword = String(req.body.new_password || '');

  if (!currentPassword) return res.status(400).json({ error: '請填寫目前密碼' });

  // 新密碼規則（與後台一致：英數混合 4-20 位）
  if (!/^[A-Za-z0-9]{4,20}$/.test(newPassword)) {
    return res.status(400).json({ error: '新密碼須為 4-20 位英文或數字' });
  }
  if (!/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    return res.status(400).json({ error: '新密碼須包含英文與數字（例如 ag1234）' });
  }

  const userId = req.session.user.id;
  db.get("SELECT id, password_hash FROM users WHERE id = ?", [userId], (err, user) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!user) return res.status(404).json({ error: '使用者不存在' });

    bcrypt.compare(currentPassword, user.password_hash, (cmpErr, match) => {
      if (cmpErr) return res.status(500).json({ error: cmpErr.message });
      if (!match) return res.status(400).json({ error: '目前密碼不正確' });

      bcrypt.hash(newPassword, 10, (hashErr, hash) => {
        if (hashErr) return res.status(500).json({ error: hashErr.message });
        db.run(
          "UPDATE users SET password_hash = ? WHERE id = ?",
          [hash, userId],
          (updErr) => {
            if (updErr) return res.status(500).json({ error: updErr.message });
            res.json({ success: true });
          }
        );
      });
    });
  });
});

// ===== 審計日誌（admin only）=====
// 路徑是 /api/auth/audit-log（users.html 與 PROJECT_MAP 都這樣寫）。
// 注意：users-router 掛在 /api/auth/users，所以 handler 不能放在那裡。
router.get('/audit-log', requireRole('admin'), (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  db.all(
    "SELECT id, actor_user_id, actor_display, action, target_type, target_id, detail, strftime('%Y-%m-%dT%H:%M:%fZ', created_at) AS created_at FROM audit_log ORDER BY id DESC LIMIT ?",
    [limit],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ data: rows || [] });
    }
  );
});

// ===== 忘記密碼（使用已登記 Email 重設）=====
// 設計：登入頁不能寄信（專案沒有 SMTP），所以「重設資格」由管理員把關：
//   1) POST /password-reset/request   公開：Company ID + 已登記 Email → 建立 pending 申請（回應一律相同，避免帳號列舉）
//   2) GET  /password-reset/requests  admin：待處理／最近申請清單
//   3) POST /password-reset/requests/:id/approve  admin：核准並產生一次性連結（60 分鐘）
//   4) POST /password-reset/requests/:id/reject   admin：拒絕
//   5) GET  /password-reset/check?token=          公開：登入頁檢查連結是否有效
//   6) POST /password-reset/complete              公開：用 token 設定新密碼
// token 只存 SHA-256；用完即失效，且核准新連結會讓同一個使用者舊的連結失效。
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;          // 重設連結有效期：60 分鐘
const RESET_RATE_WINDOW_MS = 15 * 60 * 1000;        // 同一 IP 的申請間隔視窗
const RESET_RATE_MAX = Number(process.env.PASSWORD_RESET_RATE_MAX) || 8;
const RESET_PER_EMAIL_MAX = 3;                      // 同一帳號 1 小時內最多 3 次申請
const RESET_PASSWORD_REGEX = /^[A-Za-z0-9]{4,20}$/;
const RESET_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const resetIpHits = new Map();                      // IP → [timestamp…]（只在記憶體，重啟即清空）

function resetRateLimited(ip) {
  const now = Date.now();
  const hits = (resetIpHits.get(ip) || []).filter(t => now - t < RESET_RATE_WINDOW_MS);
  if (hits.length >= RESET_RATE_MAX) {
    resetIpHits.set(ip, hits);
    return true;
  }
  hits.push(now);
  resetIpHits.set(ip, hits);
  // 偶爾清掉過期的 IP 記錄，避免 Map 無限成長
  if (resetIpHits.size > 500) {
    for (const [key, list] of resetIpHits) {
      const kept = list.filter(t => now - t < RESET_RATE_WINDOW_MS);
      if (kept.length) resetIpHits.set(key, kept);
      else resetIpHits.delete(key);
    }
  }
  return false;
}

function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createResetToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, hash: hashResetToken(token) };
}

function maskEmail(email) {
  const value = String(email || '');
  const at = value.lastIndexOf('@');
  if (at <= 0) return value;
  const name = value.slice(0, at);
  const domain = value.slice(at + 1);
  const keep = name.slice(0, 1);
  return `${keep}${'*'.repeat(Math.max(1, Math.min(4, name.length - 1)))}@${domain}`;
}

function validateResetPassword(password) {
  if (!RESET_PASSWORD_REGEX.test(password)) return '密碼須為 4-20 位英文或數字';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return '密碼須包含英文與數字（例如 ag1234）';
  }
  return null;
}

function serializeResetRequest(row) {
  return {
    id: row.id,
    user_pk: row.user_id,
    login_id: row.login_id,
    display_name: row.display_name || row.login_id,
    email: row.email || row.user_email || null,
    company_name: row.company_name || null,
    company_code: row.company_code || null,
    status: row.status,
    requested_at: row.requested_at,
    expires_at: row.expires_at,
    approved_by: row.approved_by || null,
    approved_at: row.approved_at || null,
    used_at: row.used_at || null,
    is_active: row.is_active == null ? null : !!row.is_active
  };
}

// POST /api/auth/password-reset/request → 建立重設申請（公開，不做帳號列舉）
router.post('/password-reset/request', (req, res) => {
  const companyCode = String(req.body.companyCode || '').trim().toUpperCase();
  const email = String(req.body.email || '').trim().toLowerCase();

  if (!companyCode) return res.status(400).json({ error: '請填寫 Company ID' });
  if (!email) return res.status(400).json({ error: '請填寫已登記的 Email' });
  if (email.length > 120 || !RESET_EMAIL_REGEX.test(email)) {
    return res.status(400).json({ error: 'Email 格式不正確' });
  }

  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  if (resetRateLimited(ip)) {
    return res.status(429).json({ error: '申請過於頻繁，請 15 分鐘後再試' });
  }

  // 不論帳號是否存在／啟用，一律回相同訊息（避免藉由回應判斷 Email 是否已登記）
  const generic = {
    success: true,
    message: '若此 Email 已登記，重設申請已送出。請等候管理員核准，核准後管理員會把一次性重設連結交給你。'
  };

  db.get(
    `SELECT u.id, u.user_id, u.email, u.is_active, u.company_id, c.name AS company_name
       FROM users u
       JOIN companies c ON c.id = u.company_id
      WHERE UPPER(IFNULL(c.company_code, '')) = ?
        AND LOWER(IFNULL(u.email, '')) = ?
      LIMIT 1`,
    [companyCode, email],
    (err, user) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!user || !user.is_active) return res.json(generic);

      db.get(
        "SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = ? AND requested_at >= datetime('now', '-1 hour')",
        [user.id],
        (cntErr, row) => {
          if (cntErr) return res.status(500).json({ error: cntErr.message });
          if (Number(row && row.n) >= RESET_PER_EMAIL_MAX) return res.json(generic);

          // 同一使用者只保留一筆 pending（新的取代舊的）
          db.run(
            "UPDATE password_reset_requests SET status = 'superseded' WHERE user_id = ? AND status = 'pending'",
            [user.id],
            (updErr) => {
              if (updErr) return res.status(500).json({ error: updErr.message });
              db.run(
                "INSERT INTO password_reset_requests (user_id, company_id, email, status, requested_ip) VALUES (?, ?, ?, 'pending', ?)",
                [user.id, user.company_id, email, ip],
                function (insErr) {
                  if (insErr) return res.status(500).json({ error: insErr.message });
                  writeAuditLog({
                    actor: { user_id: email, display_name: email },
                    action: 'password_reset.request',
                    target_type: 'user',
                    target_id: user.id,
                    detail: `申請重設密碼（${companyCode} / ${user.user_id}），來源 IP ${ip}`
                  });
                  console.log(`[password-reset] 新申請 #${this.lastID}：${companyCode} / ${user.user_id}（${email}）IP ${ip}`);
                  res.json(generic);
                }
              );
            }
          );
        }
      );
    }
  );
});

// GET /api/auth/password-reset/requests → 重設申請清單（admin only）
router.get('/password-reset/requests', requireRole('admin'), (req, res) => {
  const status = String(req.query.status || '').trim();
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 300);

  let sql = `
    SELECT r.id, r.user_id, r.company_id, r.email, r.status, r.requested_at, r.expires_at,
           r.approved_by, r.approved_at, r.used_at,
           u.user_id AS login_id, u.display_name, u.is_active, u.email AS user_email,
           c.name AS company_name, c.company_code
      FROM password_reset_requests r
      JOIN users u ON u.id = r.user_id
      LEFT JOIN companies c ON c.id = r.company_id`;
  const params = [];
  if (status) {
    sql += ' WHERE r.status = ?';
    params.push(status);
  }
  sql += ' ORDER BY r.id DESC LIMIT ?';
  params.push(limit);

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ data: (rows || []).map(serializeResetRequest) });
  });
});

// POST /api/auth/password-reset/requests/:id/approve → 核准並產生一次性重設連結（admin only）
router.post('/password-reset/requests/:id/approve', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: '申請編號不正確' });

  db.get(
    `SELECT r.id, r.user_id, r.email, r.status, u.user_id AS login_id, u.is_active,
            c.name AS company_name, c.company_code
       FROM password_reset_requests r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN companies c ON c.id = r.company_id
      WHERE r.id = ?`,
    [id],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) return res.status(404).json({ error: '找不到這筆重設申請' });
      if (!row.is_active) return res.status(400).json({ error: '此帳號已停用，不能核准重設' });
      if (row.status === 'used') return res.status(400).json({ error: '此申請已使用過，請重新申請' });
      if (row.status === 'rejected') return res.status(400).json({ error: '此申請已被拒絕，請重新申請' });
      if (row.status === 'superseded') return res.status(400).json({ error: '此申請已被較新的申請取代' });

      const { token, hash } = createResetToken();
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
      const approver = req.session.user.display_name || req.session.user.user_id;

      const finishApprove = () => {
        // 讓同一個使用者其他「已核准但未使用」的連結立即失效
        db.run(
          "UPDATE password_reset_requests SET status = 'expired' WHERE user_id = ? AND status = 'approved' AND id <> ?",
          [row.user_id, id],
          (expErr) => {
            if (expErr) return res.status(500).json({ error: expErr.message });
            writeAuditLog({
              session: req.session,
              action: 'password_reset.approve',
              target_type: 'user',
              target_id: row.user_id,
              detail: `核准重設申請 #${id}（${row.login_id} / ${row.email || '無 Email'}），連結 60 分鐘內有效`
            });
            res.json({
              success: true,
              token,
              link: `/login.html?reset=${token}`,
              expires_at: expiresAt,
              user: {
                id: row.user_id,
                login_id: row.login_id,
                email: row.email || null,
                company_name: row.company_name || null,
                company_code: row.company_code || null
              }
            });
          }
        );
      };

      db.run(
        "UPDATE password_reset_requests SET status = 'approved', token_hash = ?, expires_at = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ?",
        [hash, expiresAt, approver, id],
        (updErr) => {
          if (updErr) return res.status(500).json({ error: updErr.message });
          finishApprove();
        }
      );
    }
  );
});

// POST /api/auth/password-reset/requests/:id/reject → 拒絕／作廢申請（admin only）
router.post('/password-reset/requests/:id/reject', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: '申請編號不正確' });

  db.get(
    `SELECT r.id, r.user_id, r.status, r.email, u.user_id AS login_id
       FROM password_reset_requests r
       JOIN users u ON u.id = r.user_id
      WHERE r.id = ?`,
    [id],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) return res.status(404).json({ error: '找不到這筆重設申請' });
      if (row.status === 'used') return res.status(400).json({ error: '此申請已使用過' });

      db.run(
        "UPDATE password_reset_requests SET status = 'rejected', token_hash = NULL WHERE id = ?",
        [id],
        function (updErr) {
          if (updErr) return res.status(500).json({ error: updErr.message });
          writeAuditLog({
            session: req.session,
            action: 'password_reset.reject',
            target_type: 'user',
            target_id: row.user_id,
            detail: `拒絕重設申請 #${id}（${row.login_id} / ${row.email || '無 Email'}）`
          });
          res.json({ success: true });
        }
      );
    }
  );
});

// GET /api/auth/password-reset/check?token=… → 登入頁檢查連結是否有效（公開）
router.get('/password-reset/check', (req, res) => {
  const token = String(req.query.token || '').trim();
  if (!token) return res.json({ valid: false, error: '缺少重設碼' });

  db.get(
    `SELECT r.id, r.user_id, r.email, r.status, r.expires_at,
            u.user_id AS login_id, u.display_name,
            c.name AS company_name, c.company_code
       FROM password_reset_requests r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN companies c ON c.id = r.company_id
      WHERE r.token_hash = ? AND r.status = 'approved'
      LIMIT 1`,
    [hashResetToken(token)],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) return res.json({ valid: false, error: '連結無效或已使用，請重新申請' });
      if (!row.expires_at || new Date(row.expires_at).getTime() < Date.now()) {
        db.run("UPDATE password_reset_requests SET status = 'expired' WHERE id = ?", [row.id], () => {});
        return res.json({ valid: false, error: '連結已過期，請重新申請' });
      }
      res.json({
        valid: true,
        login_id: row.login_id,
        display_name: row.display_name || row.login_id,
        company_name: row.company_name || null,
        company_code: row.company_code || null,
        email: maskEmail(row.email),
        expires_at: row.expires_at
      });
    }
  );
});

// POST /api/auth/password-reset/complete → 用一次性 token 設定新密碼（公開）
router.post('/password-reset/complete', (req, res) => {
  const token = String(req.body.token || '').trim();
  const newPassword = String(req.body.newPassword || '');
  if (!token) return res.status(400).json({ error: '缺少重設碼，請重新申請' });
  const passwordError = validateResetPassword(newPassword);
  if (passwordError) return res.status(400).json({ error: passwordError });

  db.get(
    `SELECT id, user_id, email, status, expires_at
       FROM password_reset_requests
      WHERE token_hash = ? AND status = 'approved'
      LIMIT 1`,
    [hashResetToken(token)],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) return res.status(400).json({ error: '連結無效或已使用，請重新申請' });
      if (!row.expires_at || new Date(row.expires_at).getTime() < Date.now()) {
        db.run("UPDATE password_reset_requests SET status = 'expired' WHERE id = ?", [row.id], () => {});
        return res.status(400).json({ error: '連結已過期，請重新申請' });
      }

      bcrypt.hash(newPassword, 10, (hashErr, passwordHash) => {
        if (hashErr) return res.status(500).json({ error: hashErr.message });

        // 重設成功同時清除失敗次數與鎖定（被鎖定的帳號也能復原）
        db.run(
          "UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?",
          [passwordHash, row.user_id],
          function (updErr) {
            if (updErr) return res.status(500).json({ error: updErr.message });
            if (!this.changes) return res.status(404).json({ error: '使用者不存在' });

            db.run(
              "UPDATE password_reset_requests SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ?",
              [row.id],
              (markErr) => {
                if (markErr) return res.status(500).json({ error: markErr.message });
                // 同一個使用者其他還沒用的連結一併失效
                db.run(
                  "UPDATE password_reset_requests SET status = 'expired' WHERE user_id = ? AND status = 'approved' AND id <> ?",
                  [row.user_id, row.id],
                  () => {}
                );
                writeAuditLog({
                  actor: { user_id: row.email || 'self-service', display_name: row.email || 'self-service' },
                  action: 'password_reset.complete',
                  target_type: 'user',
                  target_id: row.user_id,
                  detail: `已透過 Email 一次性連結重設密碼（申請 #${row.id}）`
                });
                db.get(
                  "SELECT user_id, email FROM users WHERE id = ?",
                  [row.user_id],
                  (infoErr, info) => {
                    res.json({
                      success: true,
                      user_id: info ? info.user_id : null
                    });
                  }
                );
              }
            );
          }
        );
      });
    }
  );
});

module.exports = router;