// ===== Shipper Role Project - XLS 通用工具函式 =====
// 從 xls-workflow.js 拆出（.clinerule.md：檔案大小控制）
// 職責：純函式工具（文字清理 / MAWB / 航班 / 日期 / 電話抽取），無副作用、無外部依賴。
// 提供給 xls-workflow.js / xls-cnee.js / xls-sli-eli.js 共用。


// ===== 工具函式 =====

/** 等待 ms 毫秒 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 過濾非必要字元（移除 xlsx 常見的 _x000D_ 控制字元） */
function cleanCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && v instanceof Date) return v;
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((part) => String(part && part.text || '')).join('').replace(/_x000D_/g, ' ').replace(/\r/g, ' ').replace(/\u00a0/g, ' ').trim();
    if (typeof v.text === 'string') return cleanCell(v.text);
    if (v.result !== undefined && v.result !== null) return cleanCell(v.result);
    if (Array.isArray(v)) return v.map(cleanCell).join('');
    return '';
  }
  let s = String(v);
  s = s.replace(/_x000D_/g, ' ').replace(/\r/g, ' ').replace(/\u00a0/g, ' ');
  return s.trim();
}

/**
 * 解析 ExcelJS 儲存格原始值 → 可直接使用／顯示的基本型別。
 *
 * ExcelJS 對「公式、富文字、超連結、錯誤值」會回傳複合物件，若直接輸出就會變成 "[object Object]"：
 *   { formula, result }       → 取 Excel 快取的計算結果（例：VLOOKUP 外部連結結果 "TK0171"）
 *   { sharedFormula, result } → 同上
 *   { richText: [...] }       → 串接各段文字
 *   { text, hyperlink }       → text
 *   { error: '#N/A' }         → 錯誤字串（如 '#N/A'）
 *   有公式但 Excel 未快取結果（例如外部連結的來源檔已不存在、該格本來就是空的）→ ''
 * 非物件值原樣回傳（number / string / boolean 保持型別，Date 保持 Date）。
 */
function resolveCellValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return v;
  if (v instanceof Date) return v;
  if (Array.isArray(v.richText)) return v.richText.map((t) => (t && t.text) || '').join('');
  if (Array.isArray(v)) return v.map(resolveCellValue).join('');
  if (typeof v.text === 'string') return v.text;
  if (typeof v.error === 'string') return v.error;
  if (v.result !== undefined && v.result !== null) return resolveCellValue(v.result);
  return '';
}

/**
 * 日期／時間顯示（本地時區）。
 * 不可用 toISOString()：在 UTC+8 等時區會把「2026-09-24 00:00」變成 "2026-09-23T16:00Z" → 顯示少一天。
 * 例：new Date(2026, 8, 24) → '2026-09-24'；new Date(2026, 8, 24, 14, 11, 13) → '2026-09-24 14:11:13'
 */
function formatLocalDateTime(d) {
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const h = d.getHours();
  const mi = d.getMinutes();
  const s = d.getSeconds();
  if (!h && !mi && !s) return date; // 純日期
  return `${date} ${pad(h)}:${pad(mi)}${s ? `:${pad(s)}` : ''}`;
}

/** 抽取 MAWB#（標準化 000-00000000 或 00000000000） */
function normalizeMawb(v) {
  const s = cleanCell(v);
  const m = s.match(/(\d{3})[-\s]?(\d{8})/);
  return m ? `${m[1]}-${m[2]}` : s.replace(/[^0-9]/g, '');
}

/** 抽取航班公司代碼（航班號頭 2 個字元，如 CX257→CX、QR8409→QR、5Y8230→5Y） */
function flightCompany(flight) {
  const s = cleanCell(flight).toUpperCase();
  const m = s.match(/^([A-Z0-9]{2})/);
  return m ? m[1] : s.slice(0, 2);
}

/** 日期正規化：回傳 Date 或 null */
function normalizeDate(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = cleanCell(v);
  if (!s) return null;
  // 嘗試常見格式
  const patterns = [
    /^(\d{4})-(\d{2})-(\d{2})/,             // 2026-08-03
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})/,       // 03/08/2026 or 08/03/2026
    /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/,     // 03-Aug-2026
    /^(\d{1,2})[A-Za-z]{2}\s*([A-Za-z]{3})\s*(\d{4})/, // 3rd Aug 2026
    /^(\d{4})(\d{2})(\d{2})/,               // 20260803
  ];
  for (const p of patterns) {
    const m = s.match(p);
    if (!m) continue;
    if (p === patterns[0]) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (!isNaN(d)) return d;
    } else if (p === patterns[1]) {
      const [_, a, b, y] = m;
      // 月份在 1-12 才視為月
      if (Number(a) >= 1 && Number(a) <= 12) {
        const d = new Date(Number(y), Number(a) - 1, Number(b));
        if (!isNaN(d)) return d;
      }
    } else if (p === patterns[2] || p === patterns[3]) {
      const monthMap = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
      const mon = m[2].toUpperCase();
      if (mon in monthMap) {
        const d = new Date(Number(m[3]), monthMap[mon], Number(m[1]));
        if (!isNaN(d)) return d;
      }
    } else if (p === patterns[4]) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (!isNaN(d)) return d;
    }
  }
  // Excel serialize number
  const n = Number(s);
  if (!isNaN(n) && n > 20000 && n < 80000) {
    return excelSerialToDate(n);
  }
  return null;
}

function excelSerialToDate(serial) {
  const utcDays = Math.floor(serial - 25569);
  const d = new Date(utcDays * 86400 * 1000);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * SLI「Number and Type of Package」要顯示的件數字串（無件數 → ''）。
 * 規則：取整數、必須 > 0；Excel 引擎與疊字引擎共用同一份，兩邊輸出一字不差。
 */
function formatSliPcs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  const rounded = Math.round(n);
  if (rounded <= 0) return ''; // 例 0.4 → 取整後為 0，視為「沒有件數」，沿用模板原句
  return String(rounded);
}

/**
 * SLI「Gross Weight」要顯示的字符串（無重量 → ''）。
 * 規則：**無條件捨去小數（truncate，不四捨五入）**，顯示固定一位小數 → `48.0 KG`、`1234.0 KG`。
 * 例：48 → `48.0 KG`、48.9 → `48.0 KG`、250.9 → `250.0 KG`（2026-12-09 使用者指定：不要 round off）。
 * 由呼叫端以「字串」寫入儲存格，避免兩個引擎（Excel／疊字）顯示不同。
 */
function formatSliWeightKg(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  const truncated = Math.trunc(n);
  if (truncated <= 0) return ''; // 例 0.4 → 取整後為 0，視為「沒有重量」，沿用模板原句
  return `${truncated.toFixed(1)} KG`;
}

/** 格式化日為 DDMMM（如 03AUG） */
function formatDdmmyyyy(d) {
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return `${String(d.getDate()).padStart(2, '0')}${months[d.getMonth()]}`;
}

/** 格式化日為 YYYYMMDD（如 20260901） */
function formatYyyymmdd(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

// ===== 文件上的「航班日期」＝實際航班日期 − 1 天（2026-12-10 使用者要求）=====
// 為什麼集中在這裡：SLI／ELI 的航班日期有兩條引擎會產出（Excel COM 與疊字 overlay），
// 兩邊必須印出完全相同的日期 → 位移規則只能有一份。
//   例：航班日期 2026-10-04 → SLI `D72`／ELI `N57` 顯示 03/Oct/2026
// ⚠️ 位移**只作用在來源的實際航班日期**。payload（`sli.D72`／`eli.N57`）內的字串已經是
//    「文件顯示值」（xls-workflow 產生 recordsPayload 時已位移過），不可再位移一次 → 會變 −2 天。
const DOC_FLIGHT_DATE_SHIFT_DAYS = -1;

const MONTHS_EN_LOWER = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Date／'YYYY-MM-DD'／ISO／'dd/MMM/yyyy' → 本地時區 Date；無法解析回傳 null */
function parseLocalDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const s = String(value === null || value === undefined ? '' : value).trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = /^(\d{1,2})[/-]([A-Za-z]{3})[/-](\d{4})$/.exec(s);
  if (m) {
    const mi = MONTHS_EN_LOWER.indexOf(m[2].toLowerCase());
    if (mi >= 0) return new Date(Number(m[3]), mi, Number(m[1]));
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 平移「本地日曆日」（跨月／跨年安全；固定 00:00 避免日光節約時間位移） */
function shiftLocalDate(date, days) {
  const base = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  base.setDate(base.getDate() + (Number(days) || 0));
  return base;
}

/** Date／ISO → 'YYYY-MM-DD'（本地時區；勿用 toISOString，UTC+8 會少一天） */
function toLocalIsoDate(value) {
  const d = parseLocalDate(value);
  if (!d) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * SLI／ELI 上要顯示的航班日期（實際航班日期 − 1 天）。
 * @param {Date|string} value 實際航班日期（Date／'YYYY-MM-DD'／Excel 日期字串）
 * @param {number} [days] 位移天數（預設 DOC_FLIGHT_DATE_SHIFT_DAYS）
 * @returns {string} 'YYYY-MM-DD'；無法解析回傳 ''（呼叫端自行退回原值）
 */
function docFlightDate(value, days) {
  const d = parseLocalDate(value);
  if (!d) return '';
  return toLocalIsoDate(shiftLocalDate(d, days === undefined ? DOC_FLIGHT_DATE_SHIFT_DAYS : days));
}

/** 從 CNEE 內容抽取電話號碼 */
function extractTel(text) {
  const s = cleanCell(text);
  if (!s) return '';
  // 優先匹配 TEL:/電話/PHONE 之後的號碼
  const labeled = s.match(/(?:TEL|TELE|PHONE|電話|TEL:|電話)[:\s]*([+\d][\d\s\-()/]{6,20})/i);
  if (labeled) return labeled[1].trim();
  // 備援：抓取一般電話格式
  const generic = s.match(/[+()\d][\d\s\-()/]{7,18}/);
  return generic ? generic[0].trim() : '';
}

/** 保留巨集移除，xlsm → xlsx 格式 */
function workbookToXlsx(wb, targetPath) {
  // exceljs 讀取 xlsm 後無法直接存 xlsx 且保留所有樣式，因此採用「讀取模板 + 逐格覆寫」方式：
  // 在 makeSli / makeEli 中實作（讀 xlsm → 改 cell → save 為 xlsx）
  throw new Error('workbookToXlsx: 請改用 fillSli / fillEli');
}

/**
 * 把「來自試算表的字串」清成可安全當檔名的標籤（ZIP 檔名／資料夾名）。
 *
 * 為什麼需要：來源檔的航班欄位常是 `5Y8050/ 13th Oct` 這種「航班號 + 日期」的字串，
 * 直接拿來組 ZIP 檔名時，`/`（或 `\ : * ? " < > |`）在 Windows 會被當成路徑分隔／非法字元
 * → archiver 建立輸出檔時丟 ENOENT（父目錄不存在），整個流程失敗。
 * 實測案例：`20261013 - 5Y8050/ 13th Oct SLI x 13.zip` → ENOENT。
 *
 * 規則（結果保證在 Windows / macOS / Linux 都能當檔名）：
 *   1. 換行／TAB → 空白；`\ / : * ? " < > |` → `-`
 *   2. 移除控制字元、合併重複空白
 *   3. 去掉開頭／結尾的空白與句點（Windows 會自動截掉 → 造成「檔名不符」）
 *   4. 長度上限（預設 80 字元，避免超過檔案系統限制）
 *   5. 空字串／只有符號 → fallback；Windows 保留名稱（CON、NUL、COM1…）前面加 `_`
 *
 * @param {*} input 原始字串（可為 null）
 * @param {{fallback?:string, maxLength?:number}} [opts]
 * @returns {string}
 */
function sanitizeFileLabel(input, opts) {
  const options = opts || {};
  const fallback = options.fallback === undefined ? 'unknown' : String(options.fallback);
  const maxLength = Number(options.maxLength) > 0 ? Math.floor(Number(options.maxLength)) : 80;
  let s = String(input == null ? '' : input);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f]+/g, ' ');          // 控制字元／換行／TAB → 空白
  s = s.replace(/\s*[\\/:*?"<>|]+\s*/g, '-');      // 非法字元（連同前後空白）→ 單一 '-'（不影響既有 `20260803 - CX257`）
  s = s.replace(/\s{2,}/g, ' ');                    // 合併重複空白
  s = s.replace(/^[\s.]+/, '').replace(/[\s.]+$/, ''); // 開頭／結尾的空白與句點（Windows 會自動截掉）
  if (s.length > maxLength) s = s.slice(0, maxLength).replace(/[\s.]+$/, '');
  if (!/[^\s.\-]/.test(s)) s = fallback;            // 空字串／只剩符號 → fallback
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = `_${s}`; // Windows 保留名稱
  return s;
}

module.exports = {
  sleep,
  cleanCell,
  resolveCellValue,
  formatLocalDateTime,
  normalizeMawb,
  flightCompany,
  normalizeDate,
  excelSerialToDate,
  formatDdmmyyyy,
  formatYyyymmdd,
  formatSliPcs,
  formatSliWeightKg,
  // 文件上的航班日期（實際航班日期 − 1 天；Excel 與疊字引擎共用）
  DOC_FLIGHT_DATE_SHIFT_DAYS,
  parseLocalDate,
  toLocalIsoDate,
  shiftLocalDate,
  docFlightDate,
  extractTel,
  workbookToXlsx,
  sanitizeFileLabel,
};
