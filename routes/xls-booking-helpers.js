// ===== Shipper Role Project - XLS Booking 路由共用輔助 =====
// 從 routes/xls-booking.js 拆出（.clinerule.md：檔案大小控制）
// 職責：路徑設定、Multer 上傳設定、upload session / job 記憶體儲存、Excel 讀檔與預覽工具。

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
// OOM 防護：須早於任何 ExcelJS 讀檔載入（WPS 檔的 defined-name 巨量範圍會吃爆記憶體，詳見模組註解）
require('../scripts/xls-exceljs-guard');
const ExcelJS = require('exceljs');
const { resolveCellValue, formatLocalDateTime } = require('../scripts/xls-utils');

// ===== 路徑設定 =====
// DATA_DIR 可由環境變數覆寫（Railway：指向持久 Volume），本地維持 data/ 路徑
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const WORK_DIR = path.join(DATA_DIR, 'work');
const TEMPLATES_DIR = path.join(DATA_DIR, 'templates');

// 確保目錄存在
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(WORK_DIR, { recursive: true });
fs.mkdirSync(TEMPLATES_DIR, { recursive: true });

// ===== Multer 設定（上傳到 uploads/，隨機檔名保留副檔名） =====
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const id = crypto.randomBytes(6).toString('hex');
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${id}${ext}`);
  },
});
const upload = multer({
  storage,
  defParamCharset: 'utf8', // 正確解碼中文（簡體/繁體）檔名，避免亂碼
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.xls', '.xlsx', '.xlsm'].includes(ext)) cb(null, true);
    else cb(new Error('只支援 .xls / .xlsx / .xlsm 檔案'));
  },
});

// 記憶 upload session（簡單記憶體暫存，重啟即清空）
const uploadSessions = new Map(); // uploadId -> { files: [{id, originalName, path, sheets}] }
// 非同步 job 狀態（jobId -> { progress, message, status, result, error }）
const jobs = new Map();

// ===== 讀取 xls 檔案的 sheet 清單與預覽 =====
async function parseWorkbook(filePath) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const sheets = wb.worksheets.map((ws, idx) => ({
    index: idx,
    name: ws.name,
    rowCount: ws.rowCount,
    columnCount: ws.columnCount,
  }));
  return { wb, sheets };
}

// 預覽最多顯示 100 欄（涵蓋 CX 檔案的 AH/AI/AJ/AK 等後段欄位；實際欄數上限為 16384）
// 回傳 { rows, rowNumbers }：rowNumbers = 每個 rows[] 對應的「來源表列號」（ExcelJS eachRow 的 rn）。
// 空白列會被 ExcelJS 略過 → rows 的索引不一定等於列號，合併儲存格（MAWB# 跨多列）判定需要真正的列號。
function sheetPreviewRows(ws, maxRows = 100, maxCols = 100) {
  const rows = [];
  const rowNumbers = [];
  ws.eachRow((row, rn) => {
    if (rn > maxRows) return;
    const vals = [];
    for (let c = 1; c <= Math.min(row.cellCount, maxCols); c++) {
      // 公式格（VLOOKUP 外部連結等）在 ExcelJS 是 { formula, result } 物件，
      // 需先解析成 Excel 快取的計算結果，否則 API 會把物件送到前端顯示成 [object Object]。
      let v = resolveCellValue(row.getCell(c).value);
      if (v instanceof Date) v = formatLocalDateTime(v);
      if (v !== null && typeof v === 'object') v = '';
      vals.push(v);
    }
    rows.push(vals);
    rowNumbers.push(rn);
  });
  return { rows, rowNumbers };
}

function sheetPreview(ws, maxRows = 100, maxCols = 100) {
  return sheetPreviewRows(ws, maxRows, maxCols).rows;
}

/** 工作表的合併儲存格範圍（ExcelJS model.merges，例 ["B43:B44"]；沒有回 []） */
function sheetMerges(ws) {
  return (ws && ws.model && Array.isArray(ws.model.merges)) ? ws.model.merges : [];
}

// 清理超過保留期限的工作產物；最近修改的 job 一律保留，避免誤刪活躍工作。
function cleanupWorkResources({ workMaxAgeHours = 24, uploadMaxAgeDays = 7, dryRun = false } = {}) {
  const now = Date.now();
  const workCutoff = now - Math.max(1, Number(workMaxAgeHours) || 24) * 60 * 60 * 1000;
  const uploadCutoff = now - Math.max(1, Number(uploadMaxAgeDays) || 7) * 24 * 60 * 60 * 1000;
  const removed = [];
  const skipped = [];
  let bytes = 0;

  const removeEntry = (entryPath, stat) => {
    const item = { path: entryPath, bytes: stat.isDirectory() ? 0 : stat.size };
    if (dryRun) {
      removed.push(item);
      return;
    }
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.rmSync(entryPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
        removed.push(item);
        bytes += item.bytes;
        return;
      } catch (err) {
        lastError = err;
      }
    }
    skipped.push({ ...item, error: lastError ? lastError.code || lastError.message : '刪除失敗' });
  };

  for (const entry of fs.readdirSync(WORK_DIR, { withFileTypes: true })) {
    const entryPath = path.join(WORK_DIR, entry.name);
    const stat = fs.statSync(entryPath);
    if (stat.mtimeMs >= workCutoff) continue;
    if (entry.isDirectory() && entry.name.startsWith('job-')) removeEntry(entryPath, stat);
    if (entry.isFile() && /^report-[\da-f]{8}\.xlsx$/i.test(entry.name)) removeEntry(entryPath, stat);
  }

  for (const entry of fs.readdirSync(UPLOAD_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const entryPath = path.join(UPLOAD_DIR, entry.name);
    const stat = fs.statSync(entryPath);
    if (stat.mtimeMs < uploadCutoff) removeEntry(entryPath, stat);
  }

  if (dryRun) {
    bytes = removed.reduce((sum, item) => sum + item.bytes, 0);
  }
  return { dryRun, removedCount: removed.length, removedBytes: bytes, removed, skippedCount: skipped.length, skipped };
}

module.exports = {
  DATA_DIR,
  UPLOAD_DIR,
  WORK_DIR,
  TEMPLATES_DIR,
  upload,
  uploadSessions,
  jobs,
  parseWorkbook,
  sheetPreview,
  sheetPreviewRows,
  sheetMerges,
  cleanupWorkResources,
};
