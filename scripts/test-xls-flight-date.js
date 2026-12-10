// ===== Shipper Role Project - SLI/ELI 航班日期「−1 天」（hermetic） =====
// 使用者要求（2026-12-10）：「請修改到 flight date -1」→ 文件上印的航班日期＝來源航班日期 − 1 天。
// 驗證範圍：
//   A. 共用純函式 docFlightDate()（跨月／跨年／閏日／各種輸入格式／無法解析）
//   B. 疊字引擎：平鋪 flightDate 會 −1；payload（sli.D72／eli.N57）不再位移（避免 −2 天）
//   C. runWorkflow 端對端：合成 xlsx（真 flight_date 欄）→ payload 與排版結果都是 −1 天
//   D. 兩條引擎接線（Excel 引擎／舊 makeSli・makeEli／版面編輯器樣本）
// 用法：node scripts/test-xls-flight-date.js（不需伺服器、不需 Python）
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { execFileSync } = require('child_process');
const ExcelJS = require('exceljs');
const {
  DOC_FLIGHT_DATE_SHIFT_DAYS, docFlightDate, parseLocalDate, toLocalIsoDate,
} = require('./xls-utils');
const { runWorkflow } = require('./xls-workflow');
const { fieldText, resolveFieldValue } = require('./sli-eli-overlay');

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

/** PDF 文字（PyMuPDF）；環境沒有 Python／PyMuPDF 時回 ''（呼叫端略過該項） */
function pdfText(file) {
  const py = process.env.PYTHON || 'python';
  const code = 'import sys,pymupdf;d=pymupdf.open(sys.argv[1]);print("".join(p.get_text() for p in d))';
  try {
    return String(execFileSync(py, ['-c', code, file], { timeout: 60000, encoding: 'utf-8' }));
  } catch (e) {
    return '';
  }
}

const FLIGHT_DATE_FIELD = { key: 'sli.D72', source: 'flightDate', dateFormat: 'dd/MMM/yyyy' };
const PAYLOAD_FIELD = { key: 'sli.D72', source: 'flightDate', dateFormat: 'dd/MMM/yyyy' };
const ELI_PAYLOAD_FIELD = { key: 'eli.N57', source: 'flightDate', dateFormat: 'dd/MMM/yyyy' };

const FIELD_MAP = { 0: 'mawb', 1: 'pcs', 2: 'weight', 3: 'dest', 4: 'flight', 5: 'flight_date', 6: 'cnee_name' };
const CNEE = 'GLOBEXAIR LTD (DAY)\nUNIT 7A FAIRLIE ROAD';

(async () => {
  console.log('===== SLI/ELI 航班日期 −1 天 =====\n');

  // ---------- A. 共用純函式 ----------
  console.log('A. docFlightDate()（共用規則）');
  check('A1 位移天數預設 −1', DOC_FLIGHT_DATE_SHIFT_DAYS, -1);
  check('A2 Date 物件 −1 天', docFlightDate(new Date(2026, 9, 4)), '2026-10-03');
  check('A3 ISO 字串 −1 天', docFlightDate('2026-10-04'), '2026-10-03');
  check('A4 帶時間的 ISO 用「本地日期」計算（UTC+8 不會少一天）', docFlightDate('2026-10-04T23:30:00+08:00'), '2026-10-03');
  check('A5 Excel 顯示格式 dd/MMM/yyyy', docFlightDate('13/Oct/2026'), '2026-10-12');
  check('A6 跨月：1 Oct → 30 Sep', docFlightDate('2026-10-01'), '2026-09-30');
  check('A7 跨年：1 Jan → 31 Dec（前一年）', docFlightDate('2027-01-01'), '2026-12-31');
  check('A8 閏年：1 Mar → 29 Feb', docFlightDate('2028-03-01'), '2028-02-29');
  check('A9 非閏年：1 Mar → 28 Feb', docFlightDate('2027-03-01'), '2027-02-28');
  check('A10 空值／無法解析 → 空字串（呼叫端退回原值）', [
    docFlightDate(''), docFlightDate(null), docFlightDate(undefined), docFlightDate('not a date'),
  ], ['', '', '', '']);
  check('A11 自訂位移天數（負／正）', [docFlightDate('2026-10-04', -3), docFlightDate('2026-10-04', 1)],
    ['2026-10-01', '2026-10-05']);
  check('A12 parseLocalDate／toLocalIsoDate 基本行為', [
    toLocalIsoDate(parseLocalDate('2026-10-04')),
    toLocalIsoDate(parseLocalDate(new Date(2026, 0, 9))),
  ], ['2026-10-04', '2026-01-09']);

  // ---------- B. 疊字引擎（單一決定點）----------
  console.log('\nB. 疊字引擎：平鋪 −1、payload 不重複位移');
  check('B1 平鋪 flightDate（Date）→ 畫 −1 天',
    fieldText({ flightDate: new Date(2026, 9, 4) }, FLIGHT_DATE_FIELD), '03/Oct/2026');
  check('B2 平鋪 flightDate（ISO 字串）→ 畫 −1 天',
    fieldText({ flightDate: '2026-10-04' }, FLIGHT_DATE_FIELD), '03/Oct/2026');
  check('B3 payload sli.D72（已是顯示值）→ 原樣畫，不再 −1',
    fieldText({ sli: { D72: '2026-10-03' } }, PAYLOAD_FIELD), '03/Oct/2026');
  check('B4 payload eli.N57（已是顯示值）→ 原樣畫，不再 −1',
    fieldText({ eli: { N57: '2026-10-03' } }, ELI_PAYLOAD_FIELD), '03/Oct/2026');
  check('B5 平鋪優先於 payload（樣本／直接呼叫 API 的情況）',
    resolveFieldValue({ flightDate: '2026-10-04', sli: { D72: '2026-01-01' } }, FLIGHT_DATE_FIELD), '2026-10-03');
  check('B6 無法解析的平鋪日期 → 退回原值（不畫空）',
    resolveFieldValue({ flightDate: 'TBA' }, FLIGHT_DATE_FIELD), 'TBA');

  // ---------- C. runWorkflow 端對端 ----------
  console.log('\nC. runWorkflow 端對端（合成 xlsx，flight_date 欄 = 04/Oct/2026）');
  const tmp = path.join(DATA, 'test-xls-flight-date');
  await fsp.rm(tmp, { recursive: true, force: true });
  await fsp.mkdir(tmp, { recursive: true });
  const reportCopy = path.join(tmp, 'report-copy.xlsx');
  await fsp.copyFile(path.join(TEMPLATES, 'shipper-role-summary-2026.xlsx'), reportCopy);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('配舱计划');
  ws.addRow(['MAWB', 'PCS', 'WT', 'DEST', 'FLIGHT', 'FLIGHT DATE', 'CNEE']);
  const dateRow = ws.addRow(['160-88888881', 12, 48, 'LHR', 'CX257', new Date(2026, 9, 4), CNEE]);
  dateRow.getCell(6).numFmt = 'dd/mm/yyyy';
  ws.addRow(['160-88888882', 5, 20, 'LHR', 'CX257', new Date(2027, 0, 1), CNEE]); // 跨年
  const srcPath = path.join(tmp, 'synthetic-flight-date.xlsx');
  await wb.xlsx.writeFile(srcPath);

  const result = await runWorkflow({
    files: [{ originalName: 'synthetic-flight-date.xlsx', path: srcPath }],
    defs: [{ fileIndex: 0, sheetIndex: 0, headerRow: 1, firstDataRow: 2, fieldMap: FIELD_MAP }],
    reportTemplate: reportCopy,
    sliTemplate: path.join(TEMPLATES, 'cainiao-sli-eli-template.xlsx'),
    concurrency: 1,
    pdfEngine: 'overlay',
  });
  check('C1 兩筆都成功', [result.count, result.errors], [2, []]);

  const pdfs = fs.readdirSync(result.workDir).filter((f) => /^\d{3}-\d{8}\.pdf$/.test(f)).sort();
  check('C2 兩份 PDF 都產出', pdfs, ['160-88888881.pdf', '160-88888882.pdf']);

  // PDF 實際文字（PyMuPDF）→ 這是使用者真正看到的內容
  const text1 = pdfText(path.join(result.workDir, '160-88888881.pdf'));
  const text2 = pdfText(path.join(result.workDir, '160-88888882.pdf'));
  if (!text1 || !text2) {
    console.log('  ⚠️ 環境沒有 PyMuPDF → 略過 PDF 文字檢查（A／B／D 仍已驗證）');
  } else {
    check('C3 SLI/ELI 印出 03/Oct/2026（04/Oct −1）',
      [text1.includes('03/Oct/2026'), text1.includes('04/Oct/2026')], [true, false]);
    check('C4 SLI 與 ELI 兩頁同一天', (text1.match(/03\/Oct\/2026/g) || []).length >= 2, true);
    check('C5 跨年航班印出 31/Dec/2026（01/Jan/2027 −1）',
      [text2.includes('31/Dec/2026'), text2.includes('01/Jan/2027')], [true, false]);
  }

  // ---------- D. 兩條引擎接線 ----------
  console.log('\nD. 兩條引擎／編輯器接線');
  const wfSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xls-workflow.js'), 'utf8');
  const sliEliSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'xls-sli-eli.js'), 'utf8');
  const overlaySrc = fs.readFileSync(path.join(ROOT, 'scripts', 'sli-eli-overlay.js'), 'utf8');
  const layoutRouteSrc = fs.readFileSync(path.join(ROOT, 'routes', 'xls-booking-layout.js'), 'utf8');
  check('D1 Excel 引擎的 payload 用 docFlightDate（D72／N57 同一份）',
    /const dateStr = docFlightDate\(rec\.flightDate\) \|\| docFlightDate\(new Date\(\)\);/.test(wfSrc)
      && /D72: dateStr/.test(wfSrc) && /N57: dateStr/.test(wfSrc), true);
  check('D2 舊 makeSli／makeEli 也走同一份規則',
    /ws\.getCell\('D72'\)\.value = docFlightDate\(/.test(sliEliSrc)
      && /ws\.getCell\('N57'\)\.value = docFlightDate\(/.test(sliEliSrc), true);
  check('D3 疊字引擎只位移「平鋪」flightDate（payload 不位移）',
    /field\.source === 'flightDate'/.test(overlaySrc) && /const shifted = docFlightDate\(v\)/.test(overlaySrc), true);
  check('D4 版面編輯器樣本帶「實際航班日期」（預覽才會走位移路徑）',
    /flightDate: '2026-10-04'/.test(layoutRouteSrc) && /D72: '2026-10-03'/.test(layoutRouteSrc), true);

  await fsp.rm(tmp, { recursive: true, force: true });
  console.log(`\n===== ${fail === 0 ? `全部通過（${pass} 項）` : `${fail} 項失敗（通過 ${pass} 項）`} =====`);
  if (fail > 0) process.exit(1);
})().catch((e) => {
  console.error('測試失敗:', e);
  process.exit(1);
});
