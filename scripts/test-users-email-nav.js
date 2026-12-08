// ===== 使用者管理：Email 登記 ＋ 目錄（nav）權限 測試 =====
// 驗證：
//   1) 新增使用者必須有 Email（格式 / 同公司不重複），並可用 Email 登入（大小寫不分）
//   2) 舊 User ID 登入仍然可用
//   3) 目錄權限（users.nav_permissions）：
//        null = 不限制、陣列 = 只准清單內、[] = 全部隱藏；未知 key 會被清掉
//   4) 不能修改自己的目錄權限（避免把自己鎖在外面）
//   5) 前端檔案有對應的介面（Email 欄位 / 目錄權限勾選 / auth.js 套用）
// 用法：node scripts/test-users-email-nav.js（自帶伺服器 ＋ 暫存資料庫）
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3173);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(ROOT, 'data', `test-users-${Date.now()}.db`);
const CREDS = {
  companyCode: process.env.TEST_COMPANY || 'AGL',
  userId: process.env.TEST_USER || 'admin',
  password: process.env.TEST_PASSWORD || 'admin123'
};
const TEST_PASSWORD = 'user1234';

let failures = 0;
let cookie = '';

function check(label, ok, detail) {
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function req(method, url, body) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, { method, headers, body: payload });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) return { status: res.status, body: await res.json() };
  return { status: res.status, text: await res.text() };
}

function queryDb(sql, params = []) {
  return new Promise((resolve) => {
    const db = new sqlite3.Database(DB_PATH);
    db.get(sql, params, (err, row) => {
      db.close();
      if (err) return resolve(null);
      if (!row) return resolve(null);
      const values = Object.values(row);
      return resolve(values.length === 1 ? values[0] : row);
    });
  });
}

function waitForAdmin(timeoutMs = 10000) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = async () => {
      const n = await queryDb("SELECT COUNT(*) AS n FROM users WHERE user_id = 'admin'");
      if (Number(n) > 0) return resolve(true);
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(tick, 300);
    };
    tick();
  });
}

async function waitUp(child) {
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  for (let i = 0; i < 60; i += 1) {
    try {
      await fetch(`${BASE}/api/auth/me`);
      return true;
    } catch (err) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  console.log(log);
  return false;
}

// ===== 靜態檢查（不需要伺服器）=====
function staticChecks() {
  const usersHtml = fs.readFileSync(path.join(ROOT, 'public', 'users.html'), 'utf8');
  const loginHtml = fs.readFileSync(path.join(ROOT, 'public', 'login.html'), 'utf8');
  const authJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'auth.js'), 'utf8');
  const usersRouter = fs.readFileSync(path.join(ROOT, 'routes', 'auth', 'users-router.js'), 'utf8');
  const helpers = fs.readFileSync(path.join(ROOT, 'routes', 'auth', 'helpers.js'), 'utf8');

  check('users.html：新增表單有 Email 欄位', usersHtml.includes('id="f-email"'));
  check('users.html：列表有 Email 欄', /<th>Email<\/th>/.test(usersHtml));
  check('users.html：編輯視窗有目錄權限勾選', usersHtml.includes('data-nav-perm') && usersHtml.includes('f-nav-limit'));
  check('users.html：目錄 key 與 index.html 一致（13 項）', (usersHtml.match(/key: '(#section-[\w-]+|[\w-]+\.html)'/g) || []).length === 13);
  check('login.html：可輸入 Email 或 User ID', loginHtml.includes('User ID / Email'));
  check('auth.js：套用 nav_permissions', authJs.includes('nav_permissions') && authJs.includes('data-nav-restricted'));
  check('helpers.js：有目錄 key 白名單與清理函式', helpers.includes('NAV_PERMISSION_KEYS') && helpers.includes('sanitizeNavPermissions'));
  check('users-router.js：Email 驗證與唯一性', usersRouter.includes('validateEmail') && usersRouter.includes('此公司已有人使用這個 Email'));
}

(async () => {
  console.log('===== 使用者管理：Email 登記 ＋ 目錄權限 測試 =====');
  staticChecks();

  const child = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', (d) => process.stderr.write(String(d)));

  try {
    check('伺服器啟動', await waitUp(child), `port ${PORT}`);
    check('伺服器自己完成 seed（admin 存在）', await waitForAdmin(10000));

    // ---- 新 DB 的 users 欄位 ----
    const cols = await new Promise((resolve) => {
      const db = new sqlite3.Database(DB_PATH);
      db.all('PRAGMA table_info(users)', [], (err, rows) => {
        db.close();
        resolve(err ? [] : rows.map(r => r.name));
      });
    });
    check('users 表有 email 欄位', cols.includes('email'), cols.join(','));
    check('users 表有 nav_permissions 欄位', cols.includes('nav_permissions'));

    const login = await req('POST', '/api/auth/login', CREDS);
    check('admin 登入', login.status === 200, String(login.status));

    const companyRow = await queryDb('SELECT id, company_code FROM companies ORDER BY id LIMIT 1');
    const companyId = companyRow && companyRow.id;
    const companyCode = (companyRow && companyRow.company_code) || CREDS.companyCode;
    check('取得測試公司', !!companyId, String(companyId));

    // ---- 新增使用者：Email 必填 / 格式 ----
    const baseUser = { company_id: companyId, user_id: 'emailtest', password: TEST_PASSWORD, display_name: 'Email 測試', role: 'staff' };
    check('POST 缺 Email → 400', (await req('POST', '/api/auth/users', baseUser)).status === 400);
    check('POST Email 格式錯 → 400',
      (await req('POST', '/api/auth/users', { ...baseUser, email: 'not-an-email' })).status === 400);

    const created = await req('POST', '/api/auth/users', { ...baseUser, email: 'EmailTest@Example.COM' });
    check('POST 合法 Email → 200', created.status === 200, String(created.status));
    const newUserId = created.body && created.body.id;

    const list = await req('GET', '/api/auth/users?search=emailtest');
    const createdRow = (list.body.data || []).find(u => Number(u.id) === Number(newUserId)) || {};
    check('清單回傳 Email（轉小寫）', createdRow.email === 'emailtest@example.com', String(createdRow.email));
    check('預設目錄權限＝null（不限制）', createdRow.nav_permissions === null, JSON.stringify(createdRow.nav_permissions));

    // ---- 同一公司 Email / User ID 不可重複 ----
    const dupEmail = await req('POST', '/api/auth/users', { ...baseUser, user_id: 'emailtest2', email: 'EMAILTEST@example.com' });
    check('同公司重複 Email → 400', dupEmail.status === 400 && /Email/.test(dupEmail.body.error || ''), dupEmail.body.error);
    const dupId = await req('POST', '/api/auth/users', { ...baseUser, email: 'other@example.com' });
    check('同公司重複 User ID → 400', dupId.status === 400, dupId.body.error);

    // ---- 用 Email 登入（大小寫不分）＋ 舊 User ID 登入 ----
    const adminCookie = cookie;
    cookie = '';
    const byEmail = await req('POST', '/api/auth/login', { companyCode, userId: 'EMAILTEST@example.com', password: TEST_PASSWORD });
    check('用 Email 登入 → 200', byEmail.status === 200, String(byEmail.status));
    check('session 帶 email', byEmail.body && byEmail.body.user && byEmail.body.user.email === 'emailtest@example.com',
      JSON.stringify(byEmail.body && byEmail.body.user && byEmail.body.user.email));

    cookie = '';
    const byUserId = await req('POST', '/api/auth/login', { companyCode, userId: 'emailtest', password: TEST_PASSWORD });
    check('用 User ID 登入（舊方式）→ 200', byUserId.status === 200, String(byUserId.status));

    // ---- 目錄權限：設定 / 清理未知 key ----
    cookie = adminCookie;
    const setNav = await req('PUT', `/api/auth/users/${newUserId}`, {
      nav_permissions: ['#section-orders', '#section-loading-plan', 'bad-key', '#section-orders']
    });
    check('PUT 目錄權限（含未知 key）→ 200', setNav.status === 200, String(setNav.status));
    const rowAfterSet = await queryDb('SELECT nav_permissions FROM users WHERE id = ?', [newUserId]);
    check('只保留合法 key 並去重',
      rowAfterSet === JSON.stringify(['#section-orders', '#section-loading-plan']), String(rowAfterSet));

    cookie = '';
    const loginWithNav = await req('POST', '/api/auth/login', { companyCode, userId: 'emailtest', password: TEST_PASSWORD });
    const me = await req('GET', '/api/auth/me');
    check('登入後 /me 帶目錄權限清單',
      loginWithNav.status === 200 && me.status === 200 &&
      JSON.stringify(me.body.user.nav_permissions) === JSON.stringify(['#section-orders', '#section-loading-plan']),
      JSON.stringify(me.body && me.body.user && me.body.user.nav_permissions));

    cookie = adminCookie;
    check('PUT 目錄權限空陣列 → 200（全部隱藏）',
      (await req('PUT', `/api/auth/users/${newUserId}`, { nav_permissions: [] })).status === 200);
    check('DB 存 []', (await queryDb('SELECT nav_permissions FROM users WHERE id = ?', [newUserId])) === '[]');
    check('PUT 目錄權限 null → 200（不限制）',
      (await req('PUT', `/api/auth/users/${newUserId}`, { nav_permissions: null })).status === 200);
    check('DB 清成 NULL', (await queryDb('SELECT nav_permissions FROM users WHERE id = ?', [newUserId])) === null);
    check('PUT 目錄權限非陣列 → 400',
      (await req('PUT', `/api/auth/users/${newUserId}`, { nav_permissions: 'all' })).status === 400);
    check('PUT 全部未知 key → 400',
      (await req('PUT', `/api/auth/users/${newUserId}`, { nav_permissions: ['nope'] })).status === 400);

    // ---- 不能改自己的目錄權限 ----
    const adminRow = await queryDb("SELECT id FROM users WHERE user_id = 'admin'");
    const selfNav = await req('PUT', `/api/auth/users/${adminRow}`, { nav_permissions: ['#section-home'] });
    check('改自己的目錄權限 → 400', selfNav.status === 400, selfNav.body && selfNav.body.error);
    check('可以改自己的 Email／顯示名稱（不涉權限）',
      (await req('PUT', `/api/auth/users/${adminRow}`, { display_name: '系統管理員', email: 'admin@example.com' })).status === 200 &&
      (await queryDb('SELECT email FROM users WHERE id = ?', [adminRow])) === 'admin@example.com');

    // ---- 修改 Email：唯一性 / 清除 ----
    const secondUser = await req('POST', '/api/auth/users', {
      company_id: companyId,
      user_id: 'emailtest2',
      email: 'second@example.com',
      password: TEST_PASSWORD,
      display_name: 'Email 測試 2',
      role: 'staff'
    });
    check('建立第二個使用者（測 Email 唯一性）', secondUser.status === 200, String(secondUser.status));
    check('PUT 改成別人 Email → 400',
      (await req('PUT', `/api/auth/users/${newUserId}`, { email: 'second@example.com' })).status === 400);
    await req('PUT', `/api/auth/users/${newUserId}`, { email: 'emailtest-new@example.com' });
    check('PUT 修改 Email 成功', (await queryDb('SELECT email FROM users WHERE id = ?', [newUserId])) === 'emailtest-new@example.com');
    check('PUT Email 清空 → 可清除（空字串）',
      (await req('PUT', `/api/auth/users/${newUserId}`, { email: '' })).status === 200 &&
      (await queryDb('SELECT email FROM users WHERE id = ?', [newUserId])) === null);
  } catch (err) {
    console.error('測試執行失敗：', err);
    failures += 1;
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 500));
    ['', '-wal', '-shm'].forEach((suffix) => {
      try { fs.unlinkSync(DB_PATH + suffix); } catch (e) { /* 檔案仍被佔用時就算了 */ }
    });
  }

  console.log(`\n===== 完成：${failures === 0 ? '全部 PASS' : `FAIL ${failures} 項`} =====`);
  if (failures > 0) process.exitCode = 1;
})();
