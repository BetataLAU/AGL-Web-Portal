// ===== 忘記密碼（用已登記 Email 重設）測試 =====
// 驗證：
//   1) 登入頁可送出重設申請；不論 Email 是否存在都回相同訊息（避免帳號列舉）
//   2) 只有 admin 能看待處理清單／核准／拒絕（其他角色 403）
//   3) 核准後產生一次性連結（token 只存 SHA-256、60 分鐘有效、只用一次）
//   4) 設定新密碼：舊密碼失效、新密碼可登入、連結不能重複使用、過期連結拒絕
//   5) 管理員手動重設密碼會作廢未使用的申請／連結
//   6) 同一帳號 1 小時內申請次數上限、同一 IP 申請速率上限
//   7) 前端（login.html / users.html）與 DB 有對應結構
// 用法：node scripts/test-password-reset.js（自帶伺服器 ＋ 暫存 DB，不需外部服務）
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3181);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(ROOT, 'data', `test-password-reset-${Date.now()}.db`);
const SESSIONS_DIR = path.join(os.tmpdir(), `agl-test-sessions-${Date.now()}`);
const CREDS = {
  companyCode: process.env.TEST_COMPANY || 'AGL',
  userId: process.env.TEST_USER || 'admin',
  password: process.env.TEST_PASSWORD || 'admin123'
};
const OLD_PASSWORD = 'old1234';
const NEW_PASSWORD = 'newpass99';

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
      if (err || !row) return resolve(null);
      const values = Object.values(row);
      return resolve(values.length === 1 ? values[0] : row);
    });
  });
}

function runDb(sql, params = []) {
  return new Promise((resolve) => {
    const db = new sqlite3.Database(DB_PATH);
    db.run(sql, params, function (err) {
      db.close();
      resolve(err ? null : this.changes);
    });
  });
}

function waitForAdmin(timeoutMs = 12000) {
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
  child.stderr.on('data', (d) => { log += String(d); });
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
  const loginHtml = fs.readFileSync(path.join(ROOT, 'public', 'login.html'), 'utf8');
  const usersHtml = fs.readFileSync(path.join(ROOT, 'public', 'users.html'), 'utf8');
  const authRouter = fs.readFileSync(path.join(ROOT, 'routes', 'auth', 'auth-router.js'), 'utf8');
  const usersRouter = fs.readFileSync(path.join(ROOT, 'routes', 'auth', 'users-router.js'), 'utf8');
  const schema = fs.readFileSync(path.join(ROOT, 'db', 'database.js'), 'utf8');
  const pkg = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');

  check('DB：有 password_reset_requests 表（含 token_hash / status / expires_at）',
    schema.includes('CREATE TABLE IF NOT EXISTS password_reset_requests') &&
    schema.includes('token_hash') && schema.includes('expires_at'));
  check('auth-router：公開申請／檢查／完成＋admin 核准／拒絕端點',
    authRouter.includes("'/password-reset/request'") &&
    authRouter.includes("'/password-reset/check'") &&
    authRouter.includes("'/password-reset/complete'") &&
    authRouter.includes("'/password-reset/requests'") &&
    authRouter.includes("'/password-reset/requests/:id/approve'") &&
    authRouter.includes("'/password-reset/requests/:id/reject'"));
  check('auth-router：只存 token 的 SHA-256',
    authRouter.includes('sha256') && authRouter.includes('token_hash'));
  check('auth-router：admin 端點有 requireRole', (authRouter.match(/requireRole\('admin'\)/g) || []).length >= 3);
  check('login.html：有「忘記密碼」按鈕與申請／設定新密碼面板',
    loginHtml.includes('login-forgot-btn') && loginHtml.includes('reset-request-panel') &&
    loginHtml.includes('reset-complete-panel') && loginHtml.includes('/api/auth/password-reset/request') &&
    loginHtml.includes('/api/auth/password-reset/complete'));
  check('login.html：?reset=<token> 會驗證連結（不會被「已登入」導走）',
    loginHtml.includes("get('reset')") && loginHtml.includes('password-reset/check'));
  check('users.html：有「重設申請」分頁與核准端點',
    usersHtml.includes('data-tab="reset-requests"') && usersHtml.includes('/password-reset/requests/') &&
    usersHtml.includes('reset-req-tbody'));
  check('users-router：手動重設密碼會作廢未使用的重設申請',
    usersRouter.includes('password_reset_requests') && usersRouter.includes("status = 'superseded'"));
  check('helpers.js：writeAuditLog 支援非登入流程的 actor',
    fs.readFileSync(path.join(ROOT, 'routes', 'auth', 'helpers.js'), 'utf8').includes('actor'));
  check('package.json：有 test:password-reset 腳本', pkg.includes('"test:password-reset"'));
}

// ===== 主流程 =====
(async () => {
  console.log('===== 忘記密碼（Email 重設，管理員核准）測試 =====');
  staticChecks();
  try { fs.mkdirSync(SESSIONS_DIR, { recursive: true }); } catch (e) { /* ignore */ }

  const child = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH, SESSIONS_DIR }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    check('伺服器啟動', await waitUp(child), `port ${PORT}`);
    check('伺服器自己完成 seed（admin 存在）', await waitForAdmin());

    // ---- admin 登入 ----
    const adminLogin = await req('POST', '/api/auth/login', CREDS);
    check('admin 登入', adminLogin.status === 200, String(adminLogin.status));
    const adminCookie = cookie;

    const companyRow = await queryDb('SELECT id, company_code FROM companies ORDER BY id LIMIT 1');
    const companyId = companyRow && companyRow.id;
    const companyCode = (companyRow && companyRow.company_code) || CREDS.companyCode;
    check('取得測試公司', !!companyId, String(companyId));

    // ---- 建立測試使用者 ----
    const makeUser = async (user_id) => {
      const res = await req('POST', '/api/auth/users', {
        company_id: companyId,
        user_id,
        email: `${user_id}@example.com`,
        password: OLD_PASSWORD,
        display_name: `${user_id} 測試`,
        role: 'staff'
      });
      return { status: res.status, id: res.body && res.body.id };
    };
    const u1 = await makeUser('reset1');
    const u2 = await makeUser('reset2');
    const u3 = await makeUser('reset3');
    check('建立 3 個測試使用者', u1.status === 200 && u2.status === 200 && u3.status === 200,
      `${u1.status}/${u2.status}/${u3.status}`);

    // ===== 1) 申請：未知 Email 與已登記 Email 回應相同 =====
    cookie = '';
    const unknown = await req('POST', '/api/auth/password-reset/request', {
      companyCode, email: 'nobody@example.com'
    });
    check('未知 Email 申請 → 200（不洩漏帳號是否存在）', unknown.status === 200, String(unknown.status));
    check('未知 Email 不會建立申請',
      Number(await queryDb("SELECT COUNT(*) AS n FROM password_reset_requests WHERE email = 'nobody@example.com'")) === 0);

    const r1a = await req('POST', '/api/auth/password-reset/request', {
      companyCode, email: 'RESET1@Example.COM'
    });
    check('已登記 Email 申請 → 200', r1a.status === 200, String(r1a.status));
    check('回應訊息與未知 Email 相同（防列舉）', r1a.body.message === unknown.body.message);
    check('已登記 Email 建立 pending 申請',
      Number(await queryDb("SELECT COUNT(*) AS n FROM password_reset_requests WHERE status = 'pending'")) === 1);
    check('Email 以細楷儲存',
      (await queryDb('SELECT email FROM password_reset_requests WHERE user_id = ?', [u1.id])) === 'reset1@example.com');
    check('缺少 Company ID → 400',
      (await req('POST', '/api/auth/password-reset/request', { companyCode: '', email: 'reset1@example.com' })).status === 400);
    check('Email 格式錯 → 400',
      (await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'not-an-email' })).status === 400);

    // 重覆申請：舊 pending 被取代
    const r1b = await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'reset1@example.com' });
    check('重覆申請 → 200', r1b.status === 200, String(r1b.status));
    check('同一帳號只保留 1 筆 pending',
      Number(await queryDb("SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = ? AND status = 'pending'", [u1.id])) === 1);
    check('較舊的 pending 標記 superseded',
      Number(await queryDb("SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = ? AND status = 'superseded'", [u1.id])) === 1);
    const pendingId = await queryDb("SELECT id FROM password_reset_requests WHERE user_id = ? AND status = 'pending'", [u1.id]);

    // ===== 2) 權限：只有 admin 能看待處理清單／核准 =====
    cookie = adminCookie;
    const adminList = await req('GET', '/api/auth/password-reset/requests');
    const pendingRow = (adminList.body.data || []).find(r => Number(r.id) === Number(pendingId)) || {};
    check('admin 可看待處理清單', adminList.status === 200 && pendingRow.login_id === 'reset1',
      `${adminList.status} / ${pendingRow.login_id}`);
    check('清單不輸出 token 或 token_hash', pendingRow.token === undefined && pendingRow.token_hash === undefined);

    cookie = '';
    check('未登入看申請清單 → 401', (await req('GET', '/api/auth/password-reset/requests')).status === 401);

    const u1Login = await req('POST', '/api/auth/login', { companyCode, userId: 'reset1', password: OLD_PASSWORD });
    check('測試使用者可登入', u1Login.status === 200, String(u1Login.status));
    check('非 admin 看申請清單 → 403', (await req('GET', '/api/auth/password-reset/requests')).status === 403);
    check('非 admin 核准 → 403',
      (await req('POST', `/api/auth/password-reset/requests/${pendingId}/approve`)).status === 403);

    // ===== 3) 核准 → 產生一次性連結 =====
    cookie = adminCookie;
    const approve = await req('POST', `/api/auth/password-reset/requests/${pendingId}/approve`);
    const token = approve.body && approve.body.token;
    check('admin 核准 → 200', approve.status === 200, String(approve.status));
    check('回傳 64 位 hex token', typeof token === 'string' && /^[0-9a-f]{64}$/.test(token));
    check('回傳登入頁連結', approve.body.link === `/login.html?reset=${token}`);
    check('連結 60 分鐘後到期',
      Math.abs(new Date(approve.body.expires_at).getTime() - (Date.now() + 3600000)) < 120000,
      approve.body.expires_at);
    const storedHash = String(await queryDb('SELECT token_hash FROM password_reset_requests WHERE id = ?', [pendingId]));
    check('DB 存的是 SHA-256（不是明文 token）', storedHash !== token && /^[0-9a-f]{64}$/.test(storedHash));
    check('申請狀態＝approved',
      (await queryDb('SELECT status FROM password_reset_requests WHERE id = ?', [pendingId])) === 'approved');

    // ===== 4) 檢查連結 =====
    cookie = '';
    const checkOk = await req('GET', `/api/auth/password-reset/check?token=${token}`);
    check('有效連結 → valid:true', checkOk.status === 200 && checkOk.body.valid === true);
    check('回傳帳號與公司（不含完整 Email）',
      checkOk.body.login_id === 'reset1' && !!checkOk.body.company_name && String(checkOk.body.email).includes('*'),
      `${checkOk.body.login_id} / ${checkOk.body.email}`);
    const checkBad = await req('GET', '/api/auth/password-reset/check?token=deadbeef');
    check('無效連結 → valid:false', checkBad.status === 200 && checkBad.body.valid === false);

    // ===== 5) 設定新密碼 =====
    check('密碼太短 → 400',
      (await req('POST', '/api/auth/password-reset/complete', { token, newPassword: 'abc' })).status === 400);
    check('密碼沒有數字 → 400',
      (await req('POST', '/api/auth/password-reset/complete', { token, newPassword: 'abcdef' })).status === 400);
    check('錯誤 token → 400',
      (await req('POST', '/api/auth/password-reset/complete', { token: 'f'.repeat(64), newPassword: NEW_PASSWORD })).status === 400);

    const complete = await req('POST', '/api/auth/password-reset/complete', { token, newPassword: NEW_PASSWORD });
    check('合法 token 設定新密碼 → 200', complete.status === 200, JSON.stringify(complete.body));
    check('回傳帳號（方便登入頁預填）', complete.body.user_id === 'reset1');
    check('申請狀態＝used',
      (await queryDb('SELECT status FROM password_reset_requests WHERE id = ?', [pendingId])) === 'used');
    check('users.password_hash 已更新為 bcrypt',
      String(await queryDb('SELECT password_hash FROM users WHERE id = ?', [u1.id])).startsWith('$2'));

    // 舊密碼失效 / 新密碼可登入
    cookie = '';
    check('舊密碼不能再登入',
      (await req('POST', '/api/auth/login', { companyCode, userId: 'reset1', password: OLD_PASSWORD })).status === 401);
    check('新密碼可登入',
      (await req('POST', '/api/auth/login', { companyCode, userId: 'reset1', password: NEW_PASSWORD })).status === 200);
    check('token 不能重複使用 → 400',
      (await req('POST', '/api/auth/password-reset/complete', { token, newPassword: 'another99' })).status === 400);
    cookie = adminCookie;
    check('已使用的申請不能再核准 → 400',
      (await req('POST', `/api/auth/password-reset/requests/${pendingId}/approve`)).status === 400);

    // ===== 6) 拒絕流程 =====
    cookie = '';
    await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'reset1@example.com' });
    const rejectId = await queryDb("SELECT id FROM password_reset_requests WHERE user_id = ? AND status = 'pending'", [u1.id]);
    cookie = adminCookie;
    check('admin 拒絕申請 → 200', (await req('POST', `/api/auth/password-reset/requests/${rejectId}/reject`)).status === 200);
    check('狀態＝rejected', (await queryDb('SELECT status FROM password_reset_requests WHERE id = ?', [rejectId])) === 'rejected');
    check('被拒絕的申請不能核准 → 400',
      (await req('POST', `/api/auth/password-reset/requests/${rejectId}/approve`)).status === 400);

    // ===== 7) 過期連結 =====
    cookie = '';
    await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'reset2@example.com' });
    const expId = await queryDb("SELECT id FROM password_reset_requests WHERE user_id = ? AND status = 'pending'", [u2.id]);
    cookie = adminCookie;
    const expApprove = await req('POST', `/api/auth/password-reset/requests/${expId}/approve`);
    const expToken = expApprove.body.token;
    await runDb('UPDATE password_reset_requests SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 60000).toISOString(), expId]);
    cookie = '';
    const expCheck = await req('GET', `/api/auth/password-reset/check?token=${expToken}`);
    check('過期連結 → valid:false', expCheck.body.valid === false && /過期/.test(expCheck.body.error || ''), expCheck.body.error);
    check('過期連結不能重設 → 400',
      (await req('POST', '/api/auth/password-reset/complete', { token: expToken, newPassword: NEW_PASSWORD })).status === 400);
    check('過期連結標記 expired',
      (await queryDb('SELECT status FROM password_reset_requests WHERE id = ?', [expId])) === 'expired');

    // ===== 8) 管理員手動重設 → 作廢未使用的連結 =====
    cookie = '';
    await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'reset3@example.com' });
    const manualId = await queryDb("SELECT id FROM password_reset_requests WHERE user_id = ? AND status = 'pending'", [u3.id]);
    cookie = adminCookie;
    const manualApprove = await req('POST', `/api/auth/password-reset/requests/${manualId}/approve`);
    const manualToken = manualApprove.body.token;
    check('核准後連結有效',
      (await req('GET', `/api/auth/password-reset/check?token=${manualToken}`)).body.valid === true);
    check('管理員手動重設密碼 → 200',
      (await req('PUT', `/api/auth/users/${u3.id}/reset-password`, { password: 'manual99' })).status === 200);
    check('未使用的連結立即失效',
      (await req('GET', `/api/auth/password-reset/check?token=${manualToken}`)).body.valid === false);
    check('申請狀態＝superseded',
      (await queryDb('SELECT status FROM password_reset_requests WHERE id = ?', [manualId])) === 'superseded');
    cookie = '';
    check('手動重設後可用新密碼登入',
      (await req('POST', '/api/auth/login', { companyCode, userId: 'reset3', password: 'manual99' })).status === 200);

    // ===== 9) 同一帳號 1 小時內最多 3 次 =====
    cookie = '';
    const beforeCount = Number(await queryDb("SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = ? AND requested_at >= datetime('now', '-1 hour')", [u1.id]));
    const capped = await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'reset1@example.com' });
    const afterCount = Number(await queryDb("SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = ? AND requested_at >= datetime('now', '-1 hour')", [u1.id]));
    check('超過 3 次申請仍回 200（不洩漏上限）', capped.status === 200, String(capped.status));
    check('超過上限不會建立新申請', beforeCount >= 3 && afterCount === beforeCount, `${beforeCount} → ${afterCount}`);

    // ===== 10) 同一 IP 申請速率上限 =====
    const rateStatuses = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await req('POST', '/api/auth/password-reset/request', { companyCode, email: 'nobody@example.com' });
      rateStatuses.push(res.status);
    }
    check('同一 IP 短時間大量申請 → 有 429', rateStatuses.includes(429), rateStatuses.join(','));

    // ===== 11) 刪除使用者會清掉申請 =====
    cookie = adminCookie;
    check('刪除使用者 → 200', (await req('DELETE', `/api/auth/users/${u2.id}`)).status === 200);
    check('刪除後不留下孤兒申請',
      Number(await queryDb('SELECT COUNT(*) AS n FROM password_reset_requests WHERE user_id = ?', [u2.id])) === 0);

    // ===== 12) 審計日誌 =====
    const audit = await req('GET', '/api/auth/audit-log?limit=200');
    const actions = (audit.body.data || []).map(l => l.action);
    check('審計日誌有 request / approve / complete 記錄',
      actions.includes('password_reset.request') && actions.includes('password_reset.approve') &&
      actions.includes('password_reset.complete'), actions.filter(a => a.startsWith('password_reset')).join(','));
  } catch (err) {
    console.error('測試執行失敗：', err);
    failures += 1;
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 500));
    ['', '-wal', '-shm'].forEach((suffix) => {
      try { fs.unlinkSync(DB_PATH + suffix); } catch (e) { /* Windows 檔案仍被佔用時就算了 */ }
    });
    try { fs.rmSync(SESSIONS_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n===== 完成：${failures === 0 ? '全部 PASS' : `FAIL ${failures} 項`} =====`);
  if (failures > 0) process.exitCode = 1;
})();
