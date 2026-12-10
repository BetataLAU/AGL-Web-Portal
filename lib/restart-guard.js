// ===== 安全重啟守衛（restart guard）=====
// 目的：避免「改完程式碼重啟伺服器」時打斷正在操作的使用者。
//
// 三層保護（由強到弱）：
//   1) 排空（drain）：重啟前先停止接受新連線，等「進行中的請求」全部回完才真正結束行程。
//      → 使用者剛按下「儲存」的那一下不會被腰斬。
//   2) 忙碌檢查（busy）：各模組可註冊「我現在不能被打斷」的檢查（例如 xls-booking 正在跑
//      Excel/PDF 產生，job 只存在記憶體，重啟就沒了）→ 有這種事情在跑就拒絕重啟。
//   3) 最近活動（activity）：記錄最近 N 秒「有實際寫入動作」的使用者，重啟前列出來給操作者確認。
//      注意：只是「開著頁面／心跳」不算，否則永遠無法重啟。
//
// 互動式重啟（npm run restart）流程：
//   腳本寫 data/logs/.restart-request → server 看到後跑 check()：
//     * 有 busy → 寫 data/logs/.restart-result（ok:false）→ 不重啟，腳本顯示原因
//     * 有進行中請求 → 先等 drain（最多 DRAIN_MAX_MS）
//     * 有最近活動 → 除了 flag 內容為 {force:true}，一律不重啟（避免誤殺）
//     * 允許 → 廣播 server.restarting → server.close() → process.exit(0) → 啟動器重拉
const fs = require('fs');
const path = require('path');

const ACTIVITY_TTL_MS = 90 * 1000;     // 「最近有寫入動作」的判定窗
const DRAIN_MAX_MS = 20000;            // 最多等 20 秒讓進行中的請求回完
const DRAIN_POLL_MS = 250;

const state = {
  inFlight: 0,
  restarting: false,
  draining: false,
  activity: new Map(),                 // key → { display, method, path, at }
  providers: []                        // [{ label, check }]
};

// 心跳／輪詢類端點：不算「使用者在工作」（否則開著頁面就永遠不能重啟）
const IGNORED_ACTIVITY_PATTERNS = [
  /^\/api\/loading-plan\/presence/,
  /^\/api\/loading-plan\/events/,
  /^\/api\/app-info$/,
  /^\/api\/auth\/me$/,
  /^\/api\/auth\/login$/,
  /^\/api\/auth\/logout$/,
  /^\/api\/app\/restart-status$/,
  /^\/api\/app\/restart$/
];

function isIgnoredActivity(p) {
  return IGNORED_ACTIVITY_PATTERNS.some((re) => re.test(p || ''));
}

// ---- 請求計數 / 活動記錄（掛在 server.js 的 app.use 最前面）----
// SSE（long-lived）不算「進行中的請求」：它們本來就永遠不會 finish，
// 否則排空永遠要等滿 20 秒。
const IGNORED_INFLIGHT_PATTERNS = [
  /^\/api\/loading-plan\/events/,
  /^\/api\/hkia-cdp\/events/
];

function countsAsInFlight(p) {
  return !IGNORED_INFLIGHT_PATTERNS.some((re) => re.test(p || ''));
}

function trackRequest(req, res, next) {
  const tracked = countsAsInFlight(req.path);
  if (tracked) state.inFlight += 1;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (tracked) state.inFlight = Math.max(0, state.inFlight - 1);
  };
  res.on('finish', finish);
  res.on('close', finish);

  // 「寫入動作」才記錄（GET 不算；但下載 PDF 這類 GET 也可能是長時間工作 → 交給 busy provider）
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !isIgnoredActivity(req.path)) {
    const u = req.session && req.session.user;
    const key = u ? `${u.company_code || ''}／${u.user_id}` : '未登入';
    state.activity.set(key, {
      display: u ? (u.display_name || u.user_id) : '未登入',
      method,
      path: req.path,
      at: Date.now()
    });
  }
  next();
}

function pruneActivity() {
  const cutoff = Date.now() - ACTIVITY_TTL_MS;
  for (const [key, val] of state.activity) {
    if (val.at < cutoff) state.activity.delete(key);
  }
}

// ---- 模組註冊：忙碌檢查 ----
// check() 回傳 null／'' 表示「沒事」，回傳字串或 { label, count, detail } 表示「還有工作在做」
// abort() 選填：真的等不到時，呼叫它把工作主動收掉（工作應自行標記為 interrupted／可重跑）
function registerBusyProvider(label, check, abort) {
  state.providers.push({ label, check, abort });
  return () => {
    const idx = state.providers.findIndex((p) => p.check === check);
    if (idx >= 0) state.providers.splice(idx, 1);
  };
}

// 主動中止所有回報忙碌的工作（給「等不到就別等了」用）
function abortBusy() {
  const aborted = [];
  for (const p of state.providers) {
    if (!p.abort) continue;
    try {
      const n = p.abort();
      if (n) aborted.push({ label: p.label, count: n });
    } catch (err) {
      console.error(`[restart] 中止「${p.label}」失敗：${err.message}`);
    }
  }
  return aborted;
}

function collectBusy() {
  const busy = [];
  for (const p of state.providers) {
    let result = null;
    try {
      result = p.check();
    } catch (err) {
      // 檢查本身壞掉不應該擋住重啟流程，但要讓操作者知道
      busy.push({ label: p.label, detail: `檢查失敗：${err.message}`, count: 0 });
      continue;
    }
    if (!result) continue;
    if (typeof result === 'string') busy.push({ label: p.label, detail: result, count: 1 });
    else if (result.count) busy.push({ label: result.label || p.label, detail: result.detail || '', count: result.count });
  }
  return busy;
}

// ---- 狀態查詢 ----
// 重要觀念（2026-12-09 修正）：這裡的資訊只用來「告知」，**不是**用來禁止重啟。
// 100 個使用者輪流操作時，「最近 90 秒有人寫入」會永遠成立 → 若拿它當門檻，
// 就會退化成「一整個小時都不能更新」。業界做法（K8s／PM2 reload／藍綠部署）也一樣：
// 只保證「進行中的請求」有界地做完（drain），不會等全世界都閒下來。
function status() {
  pruneActivity();
  const activeUsers = Array.from(state.activity.values())
    .sort((a, b) => b.at - a.at)
    .map((a) => ({
      display: a.display,
      method: a.method,
      path: a.path,
      secondsAgo: Math.round((Date.now() - a.at) / 1000)
    }));
  const busy = collectBusy();
  const clean = busy.length === 0 && state.inFlight === 0 && activeUsers.length === 0;
  return {
    inFlight: state.inFlight,
    activeUsers,
    busy,
    // clean＝「現在是最乾淨的時機」（沒請求、沒背景工作、沒人在寫入）。
    // canRestart 永遠是 true：重啟已被設計成有界（排空＋背景工作寬限），不會被無限卡住。
    clean,
    canRestart: true,
    wouldInterrupt: {
      jobs: busy.reduce((n, b) => n + (b.count || 0), 0),
      requests: state.inFlight,
      users: activeUsers.length
    },
    restarting: state.restarting
  };
}

// ---- 排空：等進行中的請求結束 ----
function drain(server, maxMs = DRAIN_MAX_MS) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    // 先停止接受「新」連線（keep-alive 連線會在回應後自然關閉）
    try { server.close(); } catch (_) { /* ignore */ }

    const timer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      if (state.inFlight <= 0) {
        clearInterval(timer);
        resolve({ drained: true, waitedMs: elapsed, remaining: 0 });
      } else if (elapsed >= maxMs) {
        clearInterval(timer);
        resolve({ drained: false, waitedMs: elapsed, remaining: state.inFlight });
      }
    }, DRAIN_POLL_MS);
    if (typeof timer.unref === 'function') { /* 保持計時器存活，不 unref */ }
  });
}

// ---- 結果檔（給 PowerShell 腳本讀）----
function writeResult(file, payload) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  } catch (_) { /* ignore */ }
}

module.exports = {
  state,
  trackRequest,
  registerBusyProvider,
  abortBusy,
  status,
  drain,
  collectBusy,
  writeResult,
  ACTIVITY_TTL_MS,
  DRAIN_MAX_MS
};
