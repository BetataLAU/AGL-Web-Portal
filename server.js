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

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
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