// ===== Shipper Role Project：MAWB# 合併儲存格「一票多行」合併（前後端共用純函式）=====
// 前端以 <script> 載入後使用 window.XlsMergeCells；後端 scripts/xls-workflow.js 以 require() 載入同一支，
// 確保「③ 標準化預覽看到的件數／重量」與「④ 執行實際產出的 SLI」完全一致。
//
// 背景（實測 2026-12-09）：來源檔常把「同一票貨的多行」的 MAWB# 做成合併儲存格
// （例：主列 128 件 + 留倉列 38 件，MAWB# 157-96648882 的兩格被合併）。
// ExcelJS 讀合併儲存格時，範圍內每一列都會拿到主格的同一個值 → 標準化後變成「同一 MAWB 多筆」，
// 件數／重量其實分散在不同列 → SLI 只顯示 128 件（正確應該是 128 + 38 = 166）。
//
// 本模組把「MAWB# 儲存格被合併」的列視為同一票貨：件數／重量相加，其餘欄位取最完整的那一列。
//
// 安全防護（重要，別拿掉）：
//   1) 只認「涵蓋 MAWB# 那一欄」的合併範圍（其他欄被合併不影響判定）。
//   2) 範圍內每一列的 MAWB# 必須完全相同（正規化後）；有列缺值／不同 → 視為「不是同一票」，不合併。
//      → ② 預覽插入／刪除列後 rowNumbers 對不上時，這道檢查會讓合併自然失效（安全退化）。
//   3) 只合併同一份檔案內的列（跨檔同 MAWB 仍走「重覆 MAWB 只留一筆」的既有規則）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XlsMergeCells = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 合併時要「相加」的欄位（同一票貨分散在不同列）；其他欄位一律取主列的值。
  const DEFAULT_SUM_FIELDS = ['pcs', 'weight'];

  /** 主列缺欄位時可由其他列補上的欄位（CNEE／DEST／航班…都是「同一票貨」的屬性） */
  const FILL_FIELDS = ['dest', 'flight', 'flightDate', 'cnee', 'cneeTel', 'remark', 'battery', 'sourceFile'];

  /** A → 1、B → 2、AA → 27（1-based 欄序；非英文字母回 0） */
  function columnToNumber(letters) {
    const s = String(letters == null ? '' : letters).toUpperCase();
    if (!s) return 0;
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code < 65 || code > 90) return 0;
      n = n * 26 + (code - 64);
    }
    return n;
  }

  /**
   * 解析 ExcelJS 的合併範圍字串 → { top, left, bottom, right, key }（列／欄都是 1-based）。
   * 接受 "B43:B44"、"Sheet1!B43:B44"、"$B$43:$B$44"；無法解析回 null。
   */
  function parseRange(text) {
    if (!text) return null;
    const s = String(text).trim().split('!').pop().replace(/\$/g, '');
    const m = /^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/.exec(s);
    if (!m) return null;
    const left = columnToNumber(m[1]);
    const right = columnToNumber(m[3]);
    const top = Number(m[2]);
    const bottom = Number(m[4]);
    if (!left || !right || !top || !bottom) return null;
    return {
      top: Math.min(top, bottom),
      bottom: Math.max(top, bottom),
      left: Math.min(left, right),
      right: Math.max(left, right),
      key: `${m[1].toUpperCase()}${top}:${m[3].toUpperCase()}${bottom}`,
      text: s,
    };
  }

  /** 把 merges（字串或已解析物件）統一成範圍物件清單 */
  function normalizeRanges(merges) {
    if (!Array.isArray(merges)) return [];
    const out = [];
    merges.forEach((m) => {
      if (!m) return;
      if (typeof m === 'string') {
        const range = parseRange(m);
        if (range) out.push(range);
      } else if (typeof m === 'object' && Number(m.top) && Number(m.bottom)) {
        out.push({
          top: Math.min(Number(m.top), Number(m.bottom)),
          bottom: Math.max(Number(m.top), Number(m.bottom)),
          left: Number(m.left) || 0,
          right: Number(m.right) || 0,
          key: m.key || `${m.top}:${m.bottom}`,
          text: m.text || m.key || '',
        });
      }
    });
    return out;
  }

  /** 預設 MAWB 正規化（與 scripts/xls-utils.js 的 normalizeMawb 一致；呼叫端可覆寫） */
  function defaultNormalizeMawb(value) {
    const s = String(value == null ? '' : value).trim();
    const m = s.match(/(\d{3})[-\s]?(\d{8})/);
    return m ? `${m[1]}-${m[2]}` : s.replace(/[^0-9]/g, '');
  }

  /** 轉數字（容忍 "1,234.5" / 空白；非數字回 0） */
  function toNumber(value) {
    if (value === null || value === undefined || value === '') return 0;
    const n = typeof value === 'string' ? Number(value.replace(/[,\s]/g, '')) : Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  /** 件數／重量相加後保留 2 位小數（避免浮點誤差 2269.2 + 0.1 = 2269.3000000000002） */
  function roundSum(total) {
    return Math.round(total * 100) / 100;
  }

  /**
   * 單筆記錄的「完整度」分數：合併多列時用來決定哪一列當主列
   * （與 scripts/xls-workflow.js 的 recordCompleteness 完全相同，該函式已改為呼叫這裡）。
   */
  function recordScore(rec) {
    if (!rec) return 0;
    let score = 0;
    if (String(rec.cnee || '').trim()) score += 32;
    const d = rec.flightDate;
    if (d instanceof Date && !Number.isNaN(d.getTime())) score += 8;
    if (String(rec.flight || '').trim()) score += 4;
    if (String(rec.dest || '').trim()) score += 2;
    if (toNumber(rec.pcs) > 0) score += 1;
    if (toNumber(rec.weight) > 0) score += 1;
    return score;
  }

  function isEmptyValue(value) {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return value.trim() === '';
    return false;
  }

  /** 同一份合併範圍內，每一列的 MAWB# 是否都等於 mawb（有原始列資料才檢查） */
  function rangeIsSameMawb(range, mawb, ctx) {
    const { rows, indexByRow, mawbCol, normalizeMawb } = ctx;
    if (!rows) return true; // 沒有原始列資料 → 信任 ExcelJS 的合併範圍
    for (let r = range.top; r <= range.bottom; r++) {
      const idx = indexByRow.get(r);
      if (idx === undefined) return false; // 範圍內的列不在這批資料裡（被截斷／插入刪除）→ 不信任
      const row = rows[idx];
      if (!Array.isArray(row)) return false;
      if (normalizeMawb(row[mawbCol - 1]) !== mawb) return false; // 有列不同（或缺值）→ 不是同一票
    }
    return true;
  }

  /**
   * 找出記錄所屬的合併範圍（只有「涵蓋 MAWB# 欄」且「同 MAWB」的範圍才算）。
   * 回傳 null 表示這筆不合併。
   */
  function rangeForRecord(rec, ranges, ctx) {
    if (!ranges.length || !ctx.mawbCol) return null;
    const rowNo = Number(rec && rec._row);
    if (!Number.isFinite(rowNo) || rowNo <= 0) return null;
    const mawb = ctx.normalizeMawb(rec.mawb);
    if (!mawb) return null;
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i];
      if (range.top >= range.bottom) continue; // 單列範圍不會合併
      if (ctx.mawbCol < range.left || ctx.mawbCol > range.right) continue;
      if (rowNo < range.top || rowNo > range.bottom) continue;
      return rangeIsSameMawb(range, mawb, ctx) ? range : null;
    }
    return null;
  }

  /** 多列 → 一筆：件數／重量相加，其餘欄位取最完整的主列（缺的由其他列補） */
  function combineGroup(items, score, sumFields) {
    if (!items || !items.length) return null;
    if (items.length === 1) return items[0];
    let primary = items[0];
    for (let i = 1; i < items.length; i++) {
      if (score(items[i]) > score(primary)) primary = items[i];
    }
    for (const rec of items) {
      if (rec === primary) continue;
      for (const key of FILL_FIELDS) {
        if (isEmptyValue(primary[key]) && !isEmptyValue(rec[key])) primary[key] = rec[key];
      }
    }
    for (const field of sumFields) {
      let total = 0;
      let any = false;
      for (const rec of items) {
        const n = toNumber(rec[field]);
        if (n > 0) { total += n; any = true; }
      }
      if (any) primary[field] = roundSum(total);
    }
    primary.mergedRows = items.reduce((n, rec) => n + (Number(rec.mergedRows) || 1), 0);
    return primary;
  }

  /**
   * 合併「MAWB# 被合併儲存格」的多列記錄。
   *
   * @param {Array<Object>} records 已標準化的記錄；每筆需有 `mawb` 與 `_row`（來源表列號，1-based）
   * @param {Object} opts
   *   - merges      {string[]|object[]} ExcelJS `ws.model.merges`（或 parseRange 的結果）
   *   - mawbCol     {number} MAWB# 是第幾欄（1-based）；0／未給 → 不合併
   *   - rows        {Array<Array>} 原始列資料（用來驗證合併範圍內的 MAWB# 是否真的一致）
   *   - rowNumbers  {number[]} rows[] 對應的來源列號（ExcelJS eachRow 的 rn；未給＝1..n）
   *   - normalizeMawb {Function} 預設 defaultNormalizeMawb
   *   - score       {Function} 主列完整度；預設 recordScore
   *   - sumFields   {string[]} 要相加的欄位；預設 ['pcs','weight']
   * @returns {Array<Object>} 合併後的記錄（順序＝第一次出現的位置；`_row` 會移除，合併過的帶 `mergedRows`）
   */
  function combineMergedRows(records, opts) {
    const list = Array.isArray(records) ? records : [];
    const o = opts || {};
    const ranges = normalizeRanges(o.merges);
    const mawbCol = Number(o.mawbCol) || 0;
    const normalizeMawb = typeof o.normalizeMawb === 'function' ? o.normalizeMawb : defaultNormalizeMawb;
    const score = typeof o.score === 'function' ? o.score : recordScore;
    const sumFields = Array.isArray(o.sumFields) && o.sumFields.length ? o.sumFields : DEFAULT_SUM_FIELDS;
    const rows = Array.isArray(o.rows) ? o.rows : null;

    // 來源列號 → rows 的索引（有洞的資料（ExcelJS 略過空白列）也對得上）
    const indexByRow = new Map();
    if (rows) {
      const rowNumbers = Array.isArray(o.rowNumbers) ? o.rowNumbers : null;
      const aligned = rowNumbers && rowNumbers.length === rows.length;
      for (let i = 0; i < rows.length; i++) {
        const rowNo = aligned ? Number(rowNumbers[i]) : i + 1;
        if (Number.isFinite(rowNo) && rowNo > 0) indexByRow.set(rowNo, i);
      }
    }

    const ctx = { rows, indexByRow, mawbCol, normalizeMawb };
    const out = [];
    let group = null; // { key, items, outIndex }
    const flush = () => {
      if (!group) return;
      out[group.outIndex] = combineGroup(group.items, score, sumFields);
      group = null;
    };

    for (const rec of list) {
      if (!rec) continue;
      const range = rangeForRecord(rec, ranges, ctx);
      if (!range) {
        flush();
        out.push(rec);
        continue;
      }
      // 同一份合併範圍內只合併「同一個 MAWB#」的列（範圍本身有問題時也不會把不同票相加）
      const key = `${range.key}|${ctx.normalizeMawb(rec.mawb)}`;
      if (group && group.key === key) {
        group.items.push(rec);
        continue;
      }
      flush();
      group = { key, items: [rec], outIndex: out.length };
      out.push(rec);
    }
    flush();

    // `_row` 只是內部用的列號，不帶進後續流程
    out.forEach((rec) => { if (rec && rec._row !== undefined) delete rec._row; });
    return out;
  }

  return {
    DEFAULT_SUM_FIELDS,
    FILL_FIELDS,
    columnToNumber,
    parseRange,
    normalizeRanges,
    defaultNormalizeMawb,
    toNumber,
    roundSum,
    recordScore,
    combineMergedRows,
  };
});
