const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const SQLiteStore = require('connect-sqlite3')(session);

// 初始化 SQLite 數據庫（建表 + seed）
const database = require('./db/database');

// ===== 確保持久目錄（Railway Volume）就緒：首次啟動建立資料夾並複製模板 =====
// 本地（無 DATA_DIR）時此段為 no-op，維持原路徑。
const PERSIST_DIR = process.env.DATA_DIR;
if (PERSIST_DIR) {
  const templatesSrc = path.join(__dirname, 'data', 'templates');
  const templatesDst = path.join(PERSIST_DIR, 'templates');
  const workDst = path.join(PERSIST_DIR, 'work');
  const uploadsDst = path.join(PERSIST_DIR, 'uploads');
  const sessionsDst = path.join(PERSIST_DIR, 'db');
  [templatesDst, workDst, uploadsDst, sessionsDst].forEach((d) => fs.mkdirSync(d, { recursive: true }));
  // 模板是唯讀靜態檔：Volume 缺檔時從 repo 複製過去
  if (fs.existsSync(templatesSrc)) {
    fs.readdirSync(templatesSrc).forEach((f) => {
      const src = path.join(templatesSrc, f);
      const dst = path.join(templatesDst, f);
      if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
    });
  }
  console.log(`[persist] 使用持久目錄：${PERSIST_DIR}`);
}

// ===== 啟動時自動安裝 git hooks（換電腦免手動安裝，失敗不影響伺服器） =====
execFile(process.execPath, [path.join(__dirname, 'scripts', 'install-hooks.js')], { windowsHide: true, timeout: 15000 }, (hookErr, stdout, stderr) => {
  if (stdout && stdout.trim()) console.log(stdout.trim());
  if (stderr && stderr.trim()) console.error(stderr.trim());
});

// ===== 啟動時自動建立預設管理員（僅全新環境第一次） =====
// 注意：必須等資料庫 schema 初始化完成（含 companies.company_code 的相容性 ALTER TABLE）才跑，
// 否則全新 DB 的 seed 會因 `no such column: company_code` 失敗 → 沒有 admin 帳號（R4）
Promise.resolve(database.ready).then(() => {
  execFile(process.execPath, [path.join(__dirname, 'scripts', 'seed-admin.js')], { windowsHide: true, timeout: 15000 }, (seedErr, stdout, stderr) => {
    if (stdout && stdout.trim()) console.log(stdout.trim());
    if (stderr && stderr.trim()) console.error(stderr.trim());
  });
});

// 路由模組
const skillsRouter = require('./routes/skills');
const { contoursRouter, contourImageRouter } = require('./routes/contours');
const ordersRouter = require('./routes/orders');
const dbViewerRouter = require('./routes/dbviewer');
const authRouter = require('./routes/auth/auth-router');
const usersRouter = require('./routes/auth/users-router');
const xlsBookingRouter = require('./routes/xls-booking');
const uldWeightRouter = require('./routes/uld-weight');
const loadsimRouter = require('./routes/loadsim');
const loadingPlanRouter = require('./routes/loading-plan');
const hkiaCdp = require('./routes/hkia-cdp');
const { requireAuth, requireRole, requirePermission } = require('./routes/auth/middleware');
const restartGuard = require('./lib/restart-guard');

const app = express();
const PORT = process.env.PORT || 3000;

// body 上限放寬：xls-booking 的 ③ 標準化預覽會把「② 編輯後的預覽表格」送回 /cnee-preview 與 /process，
// 菜鳥/QR 這類配對檔含大量超長中文格（流向碼/渠道…），實際 UTF-8 可達 100KB 以上，超過 express 預設 100kb 會 413 並讓前端誤判「缺 CNEE」。
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    // Express 預設不認得 .jfif 副檔名，會 fallback 成 application/octet-stream。
    // 這裡明確指定 image/jpeg，確保瀏覽器（含行動裝置）能正確渲染背景圖片。
    if (path.extname(filePath).toLowerCase() === '.jfif') {
      res.setHeader('Content-Type', 'image/jpeg');
    }
    // 靜態檔一律「重新驗證」（配合 Express 預設 ETag）：
    // 檔案沒變 → 304 用快取；檔案變了 → 下載新版。部署後立即生效，不再有「看不到更新」。
    res.setHeader('Cache-Control', 'no-cache');
  }
}));

// ===== Session 中間件（登入系統用） =====
// 使用 SQLite 持久化 store（db/sessions.db）：
// - 伺服器重啟後登入狀態仍保留，不需重新登入
// - 多個 process / 重啟皆可共享 session
app.use(session({
  secret: process.env.SESSION_SECRET || 'agl-web-portal-dev-secret',
  resave: false,
  saveUninitialized: false,
  store: new SQLiteStore({
    db: 'sessions.db',
    dir: process.env.SESSIONS_DIR || (process.env.DATA_DIR ? path.join(process.env.DATA_DIR, 'db') : path.join(__dirname, 'db')),
    table: 'sessions'
  }),
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 8 // 8 小時
  }
}));

// 防止瀏覽器快取 API 回應（手機瀏覽器對 GET 請求可能回傳舊快取，導致新資料看不到）
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// 安全重啟守衛：記錄「進行中的請求」與「最近有寫入動作的使用者」（必須在 session 之後）
app.use(restartGuard.trackRequest);

// 開機時把「上次跑到一半」的背景工作標成中斷（行程已經沒了，不可能再繼續）。
// 使用者下次打開頁面輪詢 /status 就會看到「請重新執行」，而不是永遠轉圈。
setTimeout(() => {
  try {
    const jobStore = require('./lib/job-store');
    const touched = jobStore.markRunningAsInterrupted();
    if (touched.length) console.log(`[jobs] ${touched.length} 個上次未完成的工作已標記為中斷：${touched.join(', ')}`);
    jobStore.prune();
  } catch (err) {
    console.error(`[jobs] 掃描未完成工作失敗：${err.message}`);
  }
}, 1000).unref();

// ===== 首頁資訊（公開）：版本 + 最後一次提交時間 =====
// 版本取自 package.json；日期取自 `git log -1`（伺服器啟動後首次請求時計算並快取）。
// 沒有 git（或不是 repo）時退回 package.json 的檔案 mtime，前端一律保留佔位不會壞。
let appInfoCache = null;
function buildAppInfo() {
  if (appInfoCache) return Promise.resolve(appInfoCache);
  const pkg = require('./package.json');
  const info = {
    version: pkg.version || '',
    lastUpdated: null,
    lastCommitShort: null,
    lastCommit: null
  };
  return new Promise((resolve) => {
    execFile(
      'git',
      ['log', '-1', '--format=%cI%n%h%n%s'],
      { cwd: __dirname, windowsHide: true, timeout: 5000 },
      (err, stdout) => {
        if (!err && stdout) {
          const [iso, short, subject] = String(stdout).trim().split(/\r?\n/);
          info.lastUpdated = iso || null;
          info.lastCommitShort = short || null;
          info.lastCommit = subject || null;
        }
        if (!info.lastUpdated) {
          try {
            const st = fs.statSync(path.join(__dirname, 'package.json'));
            info.lastUpdated = new Date(st.mtimeMs).toISOString();
          } catch (_) { /* 保持 null */ }
        }
        appInfoCache = info;
        resolve(info);
      }
    );
  });
}
app.get('/api/app-info', (req, res, next) => {
  buildAppInfo().then((info) => res.json(info)).catch(next);
});

// ===== 由啟動器（scripts/autostart/start-server.ps1）管理時的「安全重啟」機制 =====
// 為什麼需要：node 沒有 hot-reload，改完程式碼一定要重新啟動行程。而工作排程器是以 SYSTEM
// 身分執行，一般權限停不掉它（Access is denied）→ 改成「node 自己結束，由啟動器 5 秒後重拉」，
// 這樣重啟就不必每次跳 UAC，也不必開著終端機。
// 但「重啟」會打斷別人手上的工作 → 所有重啟一律走 lib/restart-guard.js 的三層保護：
//   ① 有進行中的請求 → 先排空（最多 20 秒）再結束
//   ② 有模組回報「忙碌」（例如 Excel/PDF 產生中）→ 直接拒絕重啟
//   ③ 最近 90 秒內有人存過東西 → 除非明確 force，否則拒絕並列出是誰
// 只在 PORT_STRICT=1（＝啟動器拉起的）時啟用：手動 `npm start` 時關掉就沒人重啟，會讓網站直接下線。
const LAUNCHER_MANAGED = process.env.PORT_STRICT === '1';
const RESTART_FLAG = path.join(__dirname, 'data', 'logs', '.restart-request');
const RESTART_RESULT = path.join(__dirname, 'data', 'logs', '.restart-result.json');
// 同一個資料夾可能同時有多個實例在跑（例如正式 3000 ＋ 測試 3199），
// 觸發檔要認「PORT」，否則會重啟到另一個實例。
const MY_PORT = Number(process.env.PORT) || 3000;
// 背景工作的寬限時間：重啟時先讓它們自己做完，超過就主動中止（標記為中斷、可重跑）。
// 預設 30 秒——與 Kubernetes 的 terminationGracePeriodSeconds 同一個數量級：
// 有界、可預期，不會因為「一直有人在工作」而無限延後。
const RESTART_JOB_GRACE_MS = (() => {
  const raw = Number(process.env.RESTART_JOB_GRACE_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 30000;
})();

let activeServer = null;          // 由 startServer() 填入，排空時要 server.close()

function describeStatus(st) {
  const parts = [];
  if (st.busy.length) {
    parts.push(st.busy.map((b) => `${b.label}${b.detail ? `（${b.detail}）` : ''}`).join('、'));
  }
  if (st.activeUsers.length) {
    parts.push(`最近有寫入：${st.activeUsers.map((u) => `${u.display} ${u.secondsAgo}s前`).join('、')}`);
  }
  if (st.inFlight) parts.push(`${st.inFlight} 個請求進行中`);
  return parts.join('；');
}

// 第一階段：只「判斷」能不能重啟（不排空、不結束）
// 政策（2026-12-09 修正）：**永遠可以重啟**。100 個使用者輪流操作時，
// 「最近有人寫入」會一直成立，若拿它當門檻就等於永遠不能更新。
// 正確做法是「有界地保護」：進行中的請求排空（最多 20 秒）、背景工作給寬限（預設 30 秒）。
function evaluateRestart(force, selfRequest) {
  const st = restartGuard.status();
  if (selfRequest) st.inFlight = Math.max(0, st.inFlight - 1);
  st.clean = st.clean && st.inFlight === 0;
  return {
    ok: true,
    status: st,
    willInterrupt: {
      jobs: st.busy.reduce((n, b) => n + (b.count || 0), 0),
      users: st.activeUsers.length
    }
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 第二階段：等背景工作 → 排空 → 結束行程（呼叫端必須確定已經回應完畢）
// jobGraceMs：給背景工作自己做完的時間（預設 30 秒，0＝完全不等）。
//   等到期限還沒做完 → 主動中止（工作會被標記成 interrupted，前端會明確告知可重跑）。
async function drainAndExit(reason, { jobGraceMs = RESTART_JOB_GRACE_MS } = {}) {
  if (restartGuard.state.restarting) return;
  restartGuard.state.restarting = true;
  restartGuard.state.draining = true;

  // ① 背景工作：有界等待（不是無限等，也不是一刀就砍）
  let busy = restartGuard.collectBusy();
  if (busy.length) {
    const total = busy.reduce((n, b) => n + (b.count || 0), 0);
    if (jobGraceMs > 0) {
      console.log(`[restart] 有 ${total} 個背景工作（${busy.map((b) => b.label).join('、')}）→ 先等最多 ${Math.round(jobGraceMs / 1000)} 秒…`);
      const deadline = Date.now() + jobGraceMs;
      while (busy.length && Date.now() < deadline) {
        await sleep(1000);
        busy = restartGuard.collectBusy();
      }
    }
    if (busy.length) {
      const left = busy.reduce((n, b) => n + (b.count || 0), 0);
      console.warn(`[restart] 仍有 ${left} 個背景工作未完成 → 主動中止（會標記為中斷，使用者可重新執行）`);
      const aborted = restartGuard.abortBusy();
      if (aborted.length) {
        console.log(`[restart] 已中止：${aborted.map((a) => `${a.label} x${a.count}`).join('、')}`);
      }
      // 給中止一個收尾的時間（子程序結束、記錄寫檔）
      await sleep(1500);
    } else {
      console.log('[restart] 背景工作都已結束 → 繼續。');
    }
  }

  // ② 排空：停止接受新連線、等進行中的請求回完
  const inFlight = restartGuard.state.inFlight;
  console.log(`[restart] 排空進行中的請求（目前 ${inFlight} 個）…`);
  const drained = activeServer ? await restartGuard.drain(activeServer) : { drained: true, waitedMs: 0, remaining: 0 };
  console.log(`[restart] 排空完成：等了 ${drained.waitedMs}ms，剩餘 ${drained.remaining} 個請求。`);
  console.log('[restart] 結束行程，啟動器會在 5 秒內重新拉起（新程式碼）。');
  // 留一點時間讓最後的回應送出去
  setTimeout(() => process.exit(0), 300);
}

if (LAUNCHER_MANAGED) {
  // 觸發檔：`npm run restart` 只是「寫一個檔案」（不需要管理員權限），這裡每 1.5 秒看一眼。
  // 內容是 JSON：{ force: bool, port: number }
  try { fs.mkdirSync(path.dirname(RESTART_FLAG), { recursive: true }); } catch (_) { /* ignore */ }
  setInterval(() => {
    if (!fs.existsSync(RESTART_FLAG)) return;
    let force = false;
    let graceMs = RESTART_JOB_GRACE_MS;
    try {
      const raw = fs.readFileSync(RESTART_FLAG, 'utf8').trim();
      let payload = null;
      if (raw) {
        try { payload = JSON.parse(raw); } catch (_) { payload = { force: raw === 'force' }; }
      }
      if (payload && payload.port != null && Number(payload.port) !== MY_PORT) {
        return;   // 不是給這個 port 的觸發檔 → 留給另一個實例處理
      }
      force = !!(payload && payload.force === true);
      const g = Number(payload && payload.jobGraceMs);
      if (Number.isFinite(g) && g >= 0) graceMs = Math.min(10 * 60 * 1000, g);
      fs.unlinkSync(RESTART_FLAG);
    } catch (_) { /* 讀不到就下一輪再說 */ }

    const decision = evaluateRestart(force, false);
    // 政策：永遠可以重啟（只做有界保護）。這裡不再「拒絕」，只記錄會影響什麼。
    if (decision.willInterrupt.jobs || decision.willInterrupt.users) {
      console.log(`[restart] 觸發檔：${describeStatus(decision.status)}`);
    }
    drainAndExit('觸發檔 data/logs/.restart-request', { jobGraceMs: graceMs }).catch((err) => {
      restartGuard.writeResult(RESTART_RESULT, { ok: false, reason: 'error', message: err.message, at: new Date().toISOString() });
    });
  }, 1500).unref();
}

// 給網頁／指令查詢「現在重啟會影響什麼？」
app.get('/api/app/restart-status', requireAuth, requireRole('admin'), (req, res) => {
  const st = restartGuard.status();
  // 這個請求自己也在 inFlight 裡（它是「正在處理」的那一個）→ 扣掉才不會永遠顯示「有請求進行中」
  st.inFlight = Math.max(0, st.inFlight - 1);
  st.clean = st.clean && st.inFlight === 0;
  res.json({
    managed: LAUNCHER_MANAGED,
    jobGraceMs: RESTART_JOB_GRACE_MS,
    // 永遠可以重啟；clean 只是「現在是最乾淨的時機」的提示
    canRestart: true,
    ...st
  });
});

// 從網頁打這支就能重啟（admin 登入；只在啟動器管理時可用，否則回 409 請使用者手動重啟）
app.post('/api/app/restart', requireAuth, requireRole('admin'), (req, res) => {
  if (!LAUNCHER_MANAGED) {
    return res.status(409).json({
      error: '伺服器不是由啟動器啟動（沒有 PORT_STRICT），為避免網站直接關掉沒人重啟，請手動重新啟動伺服器。'
    });
  }
  if (restartGuard.state.restarting) {
    return res.json({ ok: true, restarting: true, managed: true, already: true });
  }

  const force = !!(req.body && req.body.force);
  // 先判斷（把自己這個請求扣掉），再回應，最後才排空 →
  // 順序錯了會「排空時等到自己」而 timeout（2026-12-09 實測踩過）。
  const decision = evaluateRestart(force, true);

  // 允許 req.body.jobGraceMs 覆寫（0＝不等背景工作，直接中止）
  let jobGraceMs = RESTART_JOB_GRACE_MS;
  const override = Number(req.body && req.body.jobGraceMs);
  if (Number.isFinite(override) && override >= 0) jobGraceMs = Math.min(10 * 60 * 1000, override);

  res.json({
    ok: true,
    restarting: true,
    managed: true,
    jobGraceMs,
    willInterrupt: decision.willInterrupt,
    activeUsers: decision.status.activeUsers.map((u) => u.display),
    busy: decision.status.busy.map((b) => ({ label: b.label, count: b.count, detail: b.detail }))
  });
  // 回應送出去（finish）之後才排空 → 才不會把自己也算進「進行中的請求」
  res.on('finish', () => {
    drainAndExit('API /api/app/restart', { jobGraceMs }).catch((err) => {
      console.error(`[restart] 排空失敗：${err.message}`);
      process.exit(1);
    });
  });
});

// ===== API 路由掛載 =====
// 登入系統（公開：login 不需要登入；users 為 admin only，已在路由內保護）
app.use('/api/auth', authRouter);
app.use('/api/auth/users', usersRouter);

app.use('/api/skills', skillsRouter);
app.use('/api/contours', contoursRouter);
app.use('/api/contour-image', contourImageRouter);   // 保持舊路徑

// ===== 受保護路由：必須登入 =====
// 訂單：登入即可（requireAuth），內部另做角色/公司資料隔離與細粒度權限
app.use('/api/orders', requireAuth, ordersRouter);
// ULD 夾重系統：僅限 admin / staff
app.use('/api/uld-weight', requireRole('admin', 'staff'), uldWeightRouter);
// 模擬裝板的「雲端存檔」：僅限 admin / staff（模擬裝板本身免登入，存在本機不需要這支 API）
app.use('/api/loadsim', requireRole('admin', 'staff'), loadsimRouter);
// 執 PLAN（Loading Plan）：只要登入即可（實名登記；不設角色限制）
app.use('/api/loading-plan', requireAuth, loadingPlanRouter);
// Shipper Role Project（空運單據工具）：登入即可使用
app.use('/api/xls-booking', requireAuth, xlsBookingRouter);
// HKIA CDP Testing Site：Webhook 必須公開（HKIA 會直接 POST，不帶本平台 session）；
// 其餘（設定／Token／Proxy／歷史／SSE）僅限 admin / staff（會用到公司憑證與 API Key）。
// Webhook 一定得掛在受保護路由「之前」。
app.use('/api/hkia-cdp/webhook', hkiaCdp.webhookRouter);
app.use('/api/hkia-cdp', requireRole('admin', 'staff'), hkiaCdp.router);
// 資料庫：需具備 db_view 權限（admin/staff 預設開啟）
app.use('/api/db', requirePermission('db_view'), dbViewerRouter);

// ===== 伺服器啟動 =====
const HOST = process.env.HOST || '0.0.0.0';
const INITIAL_PORT = Number.isNaN(Number(process.env.PORT)) ? 3000 : Number(process.env.PORT || 3000);

function startServer(port) {
  const server = app.listen(port, HOST, () => {
    console.log(`服務器已啟動： http://${HOST}:${port}`);
    console.log(`內網可訪問地址： http://127.0.0.1:${port}`);
  });
  // 安全重啟排空時需要它（server.close 才能停止接受新連線）
  activeServer = server;

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      // PORT_STRICT=1（開機自動啟動／工作排程器使用）：port 被占用時**不**往上換 port，
      // 直接結束讓啟動器（scripts/autostart/start-server.ps1）判斷「是不是已經有一份在跑」。
      // 沒有這個開關時維持原行為（自動 +1），本機手動開發才不會被卡住。
      if (process.env.PORT_STRICT === '1') {
        console.error(`Port ${port} 已被占用（PORT_STRICT=1，不自動換 port），結束。`);
        process.exit(0);
      }
      const nextPort = port + 1;
      console.warn(`Port ${port} 已被占用，正在嘗試 ${nextPort}...`);
      server.close(() => startServer(nextPort));
    } else {
      console.error('服務器啟動失敗：', err.message);
      process.exit(1);
    }
  });
}

// 啟動伺服器
startServer(INITIAL_PORT);