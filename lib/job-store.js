// ===== 背景工作記錄（可跨重啟）=====
// 為什麼需要：Shipper Role 的 PDF/Excel 產生工作原本只存在記憶體（`jobs` Map），
// 重啟就整個消失 → 使用者看到進度條卡住、按了「執行產生」卻沒結果，也不知道發生什麼事。
//
// 這裡把「工作的存在與最後狀態」寫到磁碟（`data/work/_jobs/<jobId>.json`）：
//   * 重啟後 `GET /api/xls-booking/status/:jobId` 還查得到 → 前端可以明確顯示
//     「伺服器已更新，這個工作中斷了，請重新執行」，而不是 404／無限轉圈
//   * 開機時 `markRunningAsInterrupted()` 把「上次跑到一半」的記錄改成 interrupted
//
// 這讓「重啟」不需要再被背景工作綁住（見 lib/restart-guard.js 的註解）：
// 與其叫使用者等一小時，不如有界地等 30 秒、然後明確告知 + 可重跑。
const fs = require('fs');
const path = require('path');

let baseDir = null;

function configure(dir) {
  baseDir = dir;
  try { fs.mkdirSync(baseDir, { recursive: true }); } catch (_) { /* ignore */ }
}

// jobId 只允許安全字元（避免任何路徑穿越）
function jobFile(jobId) {
  const safe = String(jobId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!safe) return null;
  return path.join(baseDir, `${safe}.json`);
}

// 原子寫入：先寫 .tmp 再 rename。重啟可能剛好發生在寫入途中，不能留下半個 JSON。
function save(jobId, data) {
  if (!baseDir) return;
  const file = jobFile(jobId);
  if (!file) return;
  const payload = { ...data, jobId: String(jobId), savedAt: new Date().toISOString() };
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
  }
}

function load(jobId) {
  if (!baseDir) return null;
  const file = jobFile(jobId);
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function list() {
  if (!baseDir) return [];
  let names = [];
  try { names = fs.readdirSync(baseDir); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const rec = load(name.slice(0, -5));
    if (rec) out.push(rec);
  }
  return out;
}

// 開機時呼叫：上次「跑到一半」的工作 → interrupted（行程已經沒了，不可能再繼續）
function markRunningAsInterrupted(note) {
  const touched = [];
  for (const rec of list()) {
    if (rec.status !== 'running') continue;
    save(rec.jobId, {
      ...rec,
      status: 'interrupted',
      progress: -1,
      message: note || '伺服器重新啟動，這個工作中斷了（請重新執行）',
      error: note || '伺服器重新啟動，這個工作中斷了（請重新執行）',
      result: null,
      interruptedAt: new Date().toISOString()
    });
    touched.push(rec.jobId);
  }
  return touched;
}

// 清掉太舊的記錄（避免無限累積；預設 3 天）
function prune(maxAgeMs = 3 * 24 * 60 * 60 * 1000) {
  if (!baseDir) return 0;
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  for (const rec of list()) {
    const t = Date.parse(rec.savedAt || rec.startedAt || '') || 0;
    if (t && t < cutoff) {
      const file = jobFile(rec.jobId);
      try { if (file) { fs.unlinkSync(file); removed += 1; } } catch (_) { /* ignore */ }
    }
  }
  return removed;
}

module.exports = { configure, save, load, list, markRunningAsInterrupted, prune };
