// ===== Shipper Role Project - MAWB# 合併儲存格（一票多行）件數／重量合併（hermetic） =====
// 實測案例（2026-12-09，使用者上傳的 215 列檔）：
//   157-96648882 的 MAWB# 是「兩格合併儲存格」→ ExcelJS 讓第 43／44 列都拿到同一個 MAWB，
//   但件數分散在兩列（128 + 38）→ 原本 SLI 只顯示 128 件。
//   修正後：合併成一筆 = 166 件、重量相加；SLI 重量「無條件捨去」小數（不四捨五入）。
// 驗證範圍：
//   A. 共用純函式 public/js/utils/xls-merge-cells.js（範圍解析／合併規則／安全防護）
//   B. 後端 standardizeRows（讀原檔的合併範圍、② 預覽編輯後由前端帶回 merges）
//   C. runWorkflow 端對端（合成 xlsx 真的做合併儲存格 → 只產 1 份、件數已合併）
//   D. SLI 件數／重量格式（重量 truncate，不 round off）
//   E. 前端接線（index.html／③ 標準化預覽／④ 執行都把合併資訊帶上）
// 用法：node scripts/test-xls-merged-mawb.js（不需伺服器）
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const ExcelJS = require('exceljs');
const XlsMergeCells = require('../public/js/utils/xls-merge-cells');
const {
  standardizeRows, runWorkflow, findDuplicateMawbs, dedupeRecordsByMawb, mawbColumnOf,
} = require('./xls-workflow');
const { formatSliPcs, formatSliWeightKg } = require('./xls-utils');
const { sliStaticFields } = require('./xls-workflow');

const ROOT = path.resolve(__dirname, '..');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const TEMPLATES = path.join(DATA, 'templates');

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}：${JSON.stringify(actual)}${ok ? '' : `（預期 ${JSON.stringify(expected)}）`}`);
}

const FIELD_MAP = { 0: 'mawb', 1: 'pcs', 2: 'weight', 3: 'dest', 4: 'flight', 5: 'cnee_name' };
const CNEE = 'CAINIAO BELGIUM SRL\nRUE SAINT EXUPERY 32';

// 模擬使用者實際檔案的第 43／44 列：MAWB# 合併，件數分散（128 + 38），重量只在第一列
const HEADER = ['MAWB', 'PCS', 'WT', 'DEST', 'FLIGHT', 'CNEE'];
const DATA_ROWS = [
  ['157-96648881', 10, 100.5, 'LGG', 'QR8403', CNEE],
  ['157-96648882', 128, 2269.199, 'LGG', 'QR8403', CNEE], // 主列
  ['157-96648882', 38, null, '', '', ''],                 // 留倉列（同一票貨）
  ['157-96648883', 5, 50, 'LGG', 'QR8403', CNEE],
];

(async () => {
  console.log('===== MAWB# 合併儲存格：一票多行的件數／重量合併 =====\n');

  // ---------- A. 共用純函式 ----------
  console.log('A. xls-merge-cells（範圍解析／合併規則）');
  check('A1 欄字母轉欄序', [
    XlsMergeCells.columnToNumber('A'),
    XlsMergeCells.columnToNumber('B'),
    XlsMergeCells.columnToNumber('AA'),
  ], [1, 2, 27]);
  check('A2 解析 "B43:B44"', XlsMergeCells.parseRange('B43:B44'), {
    top: 43, bottom: 44, left: 2, right: 2, key: 'B43:B44', text: 'B43:B44',
  });
  check('A3 解析帶工作表名／絕對參照', [
    XlsMergeCells.parseRange('Sheet1!$B$43:$B$44').top,
    XlsMergeCells.parseRange('配舱计划!B43:B44').bottom,
    XlsMergeCells.parseRange('不是範圍'),
  ], [43, 44, null]);
  check('A4 MAWB# 欄序（fieldMap 0-based → 1-based）', mawbColumnOf(FIELD_MAP), 1);

  const base = [
    { mawb: '157-96648882', pcs: 128, weight: 2269.2, dest: 'LGG', flight: 'QR8403', cnee: CNEE, _row: 3 },
    { mawb: '157-96648882', pcs: 38, weight: 0, remark: '留仓单号：157-92817104', _row: 4 },
  ];
  const merged = XlsMergeCells.combineMergedRows(base, { merges: ['A3:A4'], mawbCol: 1 });
  check('A5 件數相加（128 + 38 = 166）', merged.map((r) => r.pcs), [166]);
  check('A6 重量相加（沒有重量的一列不影響）', merged.map((r) => r.weight), [2269.2]);
  check('A7 合併筆數回報 mergedRows', merged[0].mergedRows, 2);
  check('A8 主列的 DEST／航班／CNEE 保留（留倉列沒有）', [
    merged[0].dest, merged[0].flight, String(merged[0].cnee).slice(0, 6),
  ], ['LGG', 'QR8403', 'CAINIA']);
  check('A9 內部欄位 _row 不帶進後續流程', merged[0]._row, undefined);

  // 主列換人：第二列才有 CNEE／DEST（實測 157-36504591 的情況）→ 取最完整的一列當主列
  const swapped = XlsMergeCells.combineMergedRows([
    { mawb: '157-36504591', pcs: 9, weight: 100, _row: 3 },
    { mawb: '157-36504591', pcs: 1, weight: 10, cnee: 'ACME', dest: 'HKG', _row: 4 },
  ], { merges: ['A3:A4'], mawbCol: 1 });
  check('A10 主列取完整度較高者（CNEE／DEST 不丟）', [swapped[0].cnee, swapped[0].dest, swapped[0].pcs, swapped[0].weight], ['ACME', 'HKG', 10, 110]);

  // 安全防護 1：範圍涵蓋的不是 MAWB# 欄 → 不合併
  check('A11 只認「涵蓋 MAWB# 欄」的合併範圍',
    XlsMergeCells.combineMergedRows(base, { merges: ['D3:D4'], mawbCol: 1 }).length, 2);
  // 安全防護 2：合併範圍內的 MAWB# 其實不同 → 不合併（避免把不同票的件數加在一起）
  check('A12 範圍內 MAWB# 不同 → 不合併', XlsMergeCells.combineMergedRows([
    { mawb: '157-96648882', pcs: 128, _row: 3 },
    { mawb: '157-96648899', pcs: 38, _row: 4 },
  ], { merges: ['A3:A4'], mawbCol: 1 }).map((r) => r.pcs), [128, 38]);
  // 安全防護 3：② 預覽增刪列後 rowNumbers 對不上 → 驗證失敗 → 不合併
  check('A13 列號對不上（② 預覽增刪列）→ 不合併', XlsMergeCells.combineMergedRows([
    { mawb: '157-96648882', pcs: 128, _row: 3 },
    { mawb: '157-96648882', pcs: 38, _row: 4 },
  ], { merges: ['A3:A4'], mawbCol: 1, rows: [['x'], ['y']], rowNumbers: [99, 100] }).map((r) => r.pcs), [128, 38]);
  // 沒有合併範圍 → 一筆都不動（回歸保護：既有「重覆 MAWB 只留一筆」不受影響）
  const untouched = XlsMergeCells.combineMergedRows([
    { mawb: '157-96648882', pcs: 128, _row: 3 },
    { mawb: '157-96648882', pcs: 38, _row: 4 },
  ], { merges: [], mawbCol: 1 });
  check('A14 沒有合併範圍 → 不合併', untouched.map((r) => r.pcs), [128, 38]);

  // ---------- B. 後端 standardizeRows ----------
  console.log('\nB. standardizeRows（後端讀原檔的合併範圍）');
  const rows = [HEADER, ...DATA_ROWS];
  const allRecs = standardizeRows(rows, { headerRow: 1, firstDataRow: 2, fieldMap: FIELD_MAP });
  check('B1 沒有合併資訊 → 同 MAWB 仍是 2 筆（舊行為不變）', allRecs.filter((r) => r.mawb === '157-96648882').map((r) => r.pcs), [128, 38]);

  const withMerges = standardizeRows(rows, {
    headerRow: 1, firstDataRow: 2, fieldMap: FIELD_MAP, merges: ['A3:A4'],
  });
  const target = withMerges.find((r) => r.mawb === '157-96648882');
  check('B2 合併後只剩 1 筆（3 筆 → 4 列但同票合併）', withMerges.length, 3);
  check('B3 件數相加 = 166、重量 = 2269.2', [target.pcs, target.weight], [166, 2269.2]);
  check('B4 mergedRows／_row 已清理', [target.mergedRows, target._row], [2, undefined]);
  check('B5 其他票不受影響', withMerges.map((r) => `${r.mawb}:${r.pcs}`), [
    '157-96648881:10', '157-96648882:166', '157-96648883:5',
  ]);
  check('B6 合併後不算「重覆 MAWB」', findDuplicateMawbs(withMerges), []);
  check('B7 合併後再去重也不會丟資料', dedupeRecordsByMawb(withMerges).records.length, 3);

  // ② 預覽編輯過 → 前端帶回 editedRows + merges + rowNumbers（後端讀不到原檔時的做法）
  const editedRecs = standardizeRows([HEADER, ...DATA_ROWS], {
    headerRow: 1,
    firstDataRow: 2,
    fieldMap: FIELD_MAP,
    editedRows: [HEADER, ...DATA_ROWS],
    merges: ['A3:A4'],
    rowNumbers: [1, 2, 3, 4, 5],
  });
  check('B8 editedRows + merges（② 編輯過）仍合併成一筆 166', editedRecs.filter((r) => r.mawb === '157-96648882').map((r) => r.pcs), [166]);

  // 回歸保護（2026-12-09 實測踩過）：ExcelJS 的「列號」是 eachRow 的第二個參數 rn（＝row.number），
  // `row.rowNumber` 是 undefined。若呼叫端誤傳 [undefined, undefined, …] 當 rowNumbers，
  // 合併範圍內的列會被判成「對不上」→ 靜默不合併（PDF 仍只有 128 件，看起來像修正沒生效）。
  const badRowNumbers = rows.map(() => undefined);
  check('B9 rowNumbers 全是 undefined（用錯 ExcelJS 屬性）→ 安全退化不合併',
    standardizeRows(rows, {
      headerRow: 1, firstDataRow: 2, fieldMap: FIELD_MAP, merges: ['A3:A4'], rowNumbers: badRowNumbers,
    }).filter((r) => r.mawb === '157-96648882').map((r) => r.pcs), [128, 38]);

  // ---------- C. runWorkflow 端對端（真檔＋真合併儲存格） ----------
  console.log('\nC. runWorkflow 端對端（合成 xlsx 真的做了合併儲存格）');
  const tmp = path.join(DATA, 'test-xls-merged-mawb');
  await fsp.rm(tmp, { recursive: true, force: true });
  await fsp.mkdir(tmp, { recursive: true });
  const reportCopy = path.join(tmp, 'report-copy.xlsx');
  await fsp.copyFile(path.join(TEMPLATES, 'shipper-role-summary-2026.xlsx'), reportCopy);

  const srcWb = new ExcelJS.Workbook();
  const srcWs = srcWb.addWorksheet('配舱计划');
  [HEADER, ...DATA_ROWS].forEach((r) => srcWs.addRow(r));
  srcWs.mergeCells('A3:A4'); // ← 關鍵：MAWB# 兩格合併
  const srcPath = path.join(tmp, 'synthetic-merged.xlsx');
  await srcWb.xlsx.writeFile(srcPath);

  const result = await runWorkflow({
    files: [{ originalName: 'synthetic-merged.xlsx', path: srcPath }],
    defs: [{ fileIndex: 0, sheetIndex: 0, headerRow: 1, firstDataRow: 2, fieldMap: FIELD_MAP }],
    reportTemplate: reportCopy,
    sliTemplate: path.join(TEMPLATES, 'cainiao-sli-eli-template.xlsx'),
    concurrency: 1,
    pdfEngine: 'overlay',
  });
  check('C1 三張 MAWB 各制作 1 份（合併的那票也只有 1 份）', result.count, 3);
  check('C2 沒有錯誤、沒有誤判重覆', [result.errors, result.duplicates], [[], []]);
  check('C3 fileResults 記錄 3 筆（合併後）、沒有去重', result.results,
    [{ file: 'synthetic-merged.xlsx', records: 3, skipped: 0, deduped: 0 }]);
  const pdfs = fs.readdirSync(result.workDir).filter((f) => /^\d{3}-\d{8}\.pdf$/.test(f)).sort();
  check('C4 產出的 PDF 檔名', pdfs, ['157-96648881.pdf', '157-96648882.pdf', '157-96648883.pdf']);

  // ---------- D. SLI 件數／重量格式 ----------
  console.log('\nD. SLI 件數／重量（重量 truncate，不 round off）');
  check('D1 件數取整數', [formatSliPcs(166), formatSliPcs(0), formatSliPcs(null)], ['166', '', '']);
  check('D2 重量無條件捨去小數', [
    formatSliWeightKg(48),
    formatSliWeightKg(48.9),
    formatSliWeightKg(250.9),
    formatSliWeightKg(2269.199),
    formatSliWeightKg(0.4),
  ], ['48.0 KG', '48.0 KG', '250.0 KG', '2269.0 KG', '']);
  check('D3 合併後的記錄 → SLI 樑位字串（166 件／2269.0 KG）', sliStaticFields(target),
    { F29: '166', G29: '2269.0 KG' });

  // ---------- E. 前端接線（避免只改後端、畫面仍顯示 128） ----------
  console.log('\nE. 前端接線');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const stdSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'xls-booking-standard.js'), 'utf8');
  const wfSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'xls-booking-workflow.js'), 'utf8');
  const routeSrc = fs.readFileSync(path.join(ROOT, 'routes', 'xls-booking.js'), 'utf8');
  check('E1 index.html 載入共用模組（且早於 xls-booking-standard.js）',
    htmlSrc.indexOf('js/utils/xls-merge-cells.js') > 0
      && htmlSrc.indexOf('js/utils/xls-merge-cells.js') < htmlSrc.indexOf('js/xls-booking-standard.js'), true);
  check('E2 ③ 用同一支純函式合併', stdSrc.includes('XlsMergeCells.combineMergedRows'), true);
  check('E3 ③ 把合併資訊帶進 CNEE 比對（後端才看得到）', stdSrc.includes('merges: f.previewEdited ? mergeInfo.merges : undefined'), true);
  check('E4 ④ 執行帶 merges／rowNumbers', wfSrc.includes('merges: mergeInfo.merges') && wfSrc.includes('rowNumbers: mergeInfo.rowNumbers'), true);
  check('E5 /preview 回傳 merges／rowNumbers', routeSrc.includes('merges: sheetMerges(ws)') && routeSrc.includes('rowNumbers: preview.rowNumbers'), true);
  check('E6 /cnee-preview 也套用合併', routeSrc.includes('merges = sheetMerges(ws)'), true);
  // ⚠️ 回歸保護：/cnee-preview 的列號必須用 eachRow 的 rn；row.rowNumber 不存在（undefined）
  //    → 合併會靜默失效（實測：③ 顯示 43 筆、目標 MAWB 出現 2 筆）。
  check('E7 /cnee-preview 用 eachRow 的 rn 當列號（不是 row.rowNumber）',
    routeSrc.includes('ws.eachRow((row, rn) =>') && routeSrc.includes('rowNums.push(rn)')
      && !/rowNums\.push\(row\.rowNumber\)/.test(routeSrc), true);
  const helperSrc = fs.readFileSync(path.join(ROOT, 'routes', 'xls-booking-helpers.js'), 'utf8');
  check('E8 /preview 的列號也用 rn（rowNumbers 與 merges 必須對得上）',
    helperSrc.includes('ws.eachRow((row, rn) =>') && helperSrc.includes('rowNumbers.push(rn)'), true);

  console.log(`\n===== ${fail === 0 ? `全部通過（${pass} 項）` : `${fail} 項失敗（通過 ${pass} 項）`} =====`);
  if (fail > 0) process.exit(1);
})().catch((e) => {
  console.error('測試失敗:', e);
  process.exit(1);
});

