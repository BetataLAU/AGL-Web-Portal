// ===== 登入系統：共用輔助函式 =====
const db = require('../../db/database');

// ===== 預設權限（依角色） =====
// permissions：細粒度權限開關（admin 全開；staff 可看全部訂單+資料庫；customer 只能看自己公司訂單）
function defaultPermissions(role) {
  if (role === 'admin') {
    return {
      orders_view: true,
      orders_edit: true,
      orders_create: true,
      orders_delete: true,
      companies_edit: true,
      db_view: true,
      users_manage: true
    };
  }
  if (role === 'staff') {
    return {
      orders_view: true,
      orders_edit: true,
      orders_create: true,
      orders_delete: true,
      companies_edit: true,
      db_view: true,
      users_manage: false
    };
  }
  // customer：只能看自己公司的訂單（orders_view 仍為 true，後端依 company_id 過濾）
  return {
    orders_view: true,
    orders_edit: false,
    orders_create: true,
    orders_delete: false,
    companies_edit: false,
    db_view: false,
    users_manage: false
  };
}

// 解析使用者的 permissions（JSON 字串 → 物件；缺省用角色預設）
function resolvePermissions(user) {
  if (user && user.permissions) {
    try {
      const parsed = JSON.parse(user.permissions);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (e) { /* fallthrough */ }
  }
  return defaultPermissions(user ? user.role : 'customer');
}

// 檢查是否為「最後一個 admin」（排除指定 id）
// cb(err, isLast)
function isLastAdmin(excludeId, cb) {
  db.get(
    "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND id != ?",
    [excludeId || -1],
    (err, row) => {
      if (err) return cb(err);
      cb(null, !row || row.cnt <= 0);
    }
  );
}

// ===== 目錄（nav）權限 =====
// 這裡的 key 必須與 public/index.html 的 nav-item href 完全一致：
//   站內錨點 #section-xxx、獨立頁面 xxx.html
// 儲存方式（users.nav_permissions）：
//   NULL / 空字串 = 不限制（全部目錄）
//   '[]'         = 全部目錄都隱藏
//   '["#section-orders", …]' = 只顯示清單內的目錄
const NAV_PERMISSION_KEYS = [
  '#section-home',
  '#section-chat',
  '#section-skills',
  '#section-contour',
  '#section-orders',
  '#section-xls-booking',
  'sli-eli-layout.html',
  '#section-loading-plan',
  '#section-loadsim',
  '#section-uld-weight',
  '#section-hkia-cdp',
  '#section-dbviewer',
  'users.html'
];

// 清理送進來的目錄 key：只留已知 key、去重、保持順序
function sanitizeNavPermissions(input) {
  if (!Array.isArray(input)) return null;
  const seen = new Set();
  const out = [];
  input.forEach(raw => {
    const key = String(raw == null ? '' : raw).trim();
    if (!NAV_PERMISSION_KEYS.includes(key)) return;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(key);
  });
  return out;
}

// 解析使用者的目錄權限：null = 不限制；陣列 = 只准這些 key
function resolveNavPermissions(user) {
  if (!user || !user.nav_permissions) return null;
  try {
    const parsed = JSON.parse(user.nav_permissions);
    if (Array.isArray(parsed)) return sanitizeNavPermissions(parsed);
  } catch (e) { /* 壞資料 → 當作不限制 */ }
  return null;
}

// 寫入審計日誌（不阻塞主流程，失敗僅 console）
// session：登入者 session；actor：非登入流程（例：登入頁送出的重設申請）可自行指定
function writeAuditLog({ session, actor, action, target_type, target_id, detail }) {
  const actorUserId = actor
    ? (actor.user_id || null)
    : (session && session.user ? session.user.user_id : null);
  const actorDisplay = actor
    ? (actor.display_name || actor.user_id || 'system')
    : (session && session.user ? (session.user.display_name || session.user.user_id) : 'system');
  db.run(
    "INSERT INTO audit_log (actor_user_id, actor_display, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?, ?)",
    [actorUserId, actorDisplay, action, target_type || '', target_id != null ? String(target_id) : '', detail || ''],
    (err) => {
      if (err) console.error('writeAuditLog failed:', err.message);
    }
  );
}

module.exports = {
  defaultPermissions,
  resolvePermissions,
  NAV_PERMISSION_KEYS,
  sanitizeNavPermissions,
  resolveNavPermissions,
  isLastAdmin,
  writeAuditLog
};