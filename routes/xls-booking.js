// ===== Shipper Role Project - XLS Booking API 路由 =====
// POST /api/xls-booking/upload                       - 上傳 source xls（多檔）
// GET  /api/xls-booking/preview/:uploadId/:fileId/:sheetIndex  - 預覽 sheet
// POST /api/xls-booking/cnee-preview                 - CNEE 對照區自動抽取 + 比對結果（供 ③ 標準化預覽）
// POST /api/xls-booking/process                      - 啟動非同步工作流程（回傳 jobId）
// GET  /api/xls-booking/status/:jobId                - 輪詢進度（progress % / message / 結果）
// GET  /api/xls-booking/download/:type/:jobId/:name  - 下載產出檔案（report / zip）
// GET  /api/xls-booking/report-template              - 直接下載 Report 模板（shipper-role-summary-2026.xlsx）
// GET  /api/xls-booking/templates                    - 模板狀態檢查
// /api/xls-booking/layout                      - SLI/ELI 版面編輯器 API（P5，見 xls-booking-layout.js）
//
// 註：路徑/Multer/session 儲存/讀檔工具已拆至 xls-booking-helpers.js（.clinerule.md：檔案大小控制）

const express = require('express');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
// OOM 防護：須早於任何 ExcelJS 讀檔載入（WPS 檔的 defined-name 巨量範圍會吃爆記憶體，詳見模組註解）
require('../scripts/xls-exceljs-guard');
const ExcelJS = require('exceljs');
const {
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
} = require('./xls-booking-helpers');
const { runWorkflow, standardizeRows, extractCneeLookupArea } = require('../scripts/xls-workflow');
const { requireRole } = require('./auth/middleware');
const layoutRouter = require('./xls-booking-layout');
const restartGuard = require('../lib/restart-guard');
const jobStore = require('../lib/job-store');

const router = express.Router();

// ===== 背景工作記錄（跨重啟）=====
// 工作只存在記憶體（`jobs` Map）→ 重啟就整個消失，使用者只看到進度條卡住。
// 這裡把狀態寫到 data/work/_jobs/<jobId>.json：重啟後 /status 還查得到，
// 前端能明確說「伺服器中斷了這個工作，請重新執行」。
jobStore.configure(path.join(WORK_DIR, '_jobs'));
jobStore.prune();

// 把記憶體中的 job 快照寫到磁碟（不含 controller 這種不能序列化的東西）
function persistJob(jobId, extra = {}) {
  const job = jobs.get(jobId);
  if (!job) return;
  const rec = {
    kind: 'xls-booking',
    progress: job.progress,
    message: job.message,
    status: job.status,
    error: job.error || null,
    // 結果只留「能讓使用者知道產出在哪」的部分；檔案本身仍在 data/work/
    result: job.result ? {
      count: job.result.count,
      zipPaths: (job.result.zipPaths || []).map((z) => ({ name: z.name, path: z.path })),
      reportPath: job.result.reportPath,
      errors: job.result.errors,
      workDir: job.result.workDir
    } : null,
    ...extra
  };
  jobStore.save(jobId, rec);
}

// ===== 安全重啟：回報「有工作在跑」＋可主動中止 =====
// 注意：這**不是**用來禁止重啟（100 個使用者輪流跑時會變成永遠不能更新）。
// server.js 只會「有界地等」（RESTART_JOB_GRACE_MS，預設 30 秒），等不到就呼叫 abort()。
// abort 後工作會被標記為 interrupted，前端明確告知可重跑；範本不會被寫壞
// （runWorkflow 先在暫存副本上做，成功才回寫 master）。
restartGuard.registerBusyProvider(
  'PDF／Excel 產生中',
  () => {
    const running = [];
    for (const [jobId, job] of jobs) {
      if (job && job.status === 'running') {
        running.push({ jobId, progress: job.progress || 0, message: job.message || '' });
      }
    }
    if (!running.length) return null;
    const first = running[0];
    return {
      label: 'Shipper Role 正在產生 PDF／Excel',
      count: running.length,
      detail: `${running.length} 個工作進行中（進度 ${first.progress}%${first.message ? `：${first.message}` : ''}）`
    };
  },
  () => {
    let aborted = 0;
    for (const [jobId, job] of jobs) {
      if (!job || job.status !== 'running') continue;
      job.status = 'interrupted';
      job.progress = -1;
      job.message = '伺服器重新啟動，這個工作中斷了（請重新執行）';
      job.error = job.message;
      persistJob(jobId, { interruptedAt: new Date().toISOString() });
      try { if (job.controller) job.controller.abort('restart'); } catch (_) { /* ignore */ }
      aborted += 1;
    }
    return aborted;
  }
);

// SLI/ELI 版面編輯器（P5）：掛在 /api/xls-booking/layout（上層已 requireAuth；寫入另檢 requireRole）
router.use('/layout', layoutRouter);

// ===== Multer 錯誤統一轉 JSON（預設 Express 錯誤處理回傳 HTML） =====
function uploadFilesMiddleware(req, res, next) {
  upload.array('files', 20)(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: '檔案超過 50MB 上限' });
      }
      return res.status(400).json({ error: err.message || '上傳失敗' });
    }
    next();
  });
}

// ===== API: 上傳 =====
router.post('/upload', uploadFilesMiddleware, async (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ error: '請上傳至少一個檔案' });
    }
    const uploadId = crypto.randomBytes(8).toString('hex');
    const fileInfos = [];
    for (const f of files) {
      let sheets = [];
      try {
        const { sheets: s } = await parseWorkbook(f.path);
        sheets = s;
      } catch (e) {
        sheets = [];
      }
      fileInfos.push({
        id: f.filename,
        originalName: f.originalname,
        path: f.path,
        sheets,
        parseError: sheets.length ? null : '無法解析（可能不是有效的 Excel 檔案）',
      });
    }
    uploadSessions.set(uploadId, { files: fileInfos });
    res.json({ uploadId, files: fileInfos.map((f) => ({ id: f.id, originalName: f.originalName, sheets: f.sheets, parseError: f.parseError })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== API: 預覽 sheet =====
router.get('/preview/:uploadId/:fileId/:sheetIndex', async (req, res) => {
  try {
    const { uploadId, fileId, sheetIndex } = req.params;
    const session = uploadSessions.get(uploadId);
    if (!session) return res.status(404).json({ error: '上傳工作階段已過期，請重新上傳' });
    const file = session.files.find((f) => f.id === fileId);
    if (!file) return res.status(404).json({ error: '找不到檔案' });
    const idx = Number(sheetIndex) || 0;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file.path);
    const ws = wb.worksheets[idx];
    if (!ws) return res.status(404).json({ error: '找不到 sheet' });
    const preview = sheetPreviewRows(ws);
    res.json({
      fileName: file.originalName,
      sheetName: ws.name,
      rows: preview.rows,
      rowNumbers: preview.rowNumbers, // rows[] 對應的來源列號（空白列會被略過）
      merges: sheetMerges(ws),        // 合併儲存格（MAWB# 跨多列 = 同一票貨；③ 合併件數／重量用）
      rowCount: ws.rowCount,
      columnCount: ws.columnCount,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== API: 清理過期 XLS 工作資源（admin/staff） =====
// 預設只清理 24 小時前的 job/report 與 7 天前的上傳檔，不會碰近期或活躍工作。
router.post('/cleanup', requireRole('admin', 'staff'), (req, res) => {
  try {
    const result = cleanupWorkResources({
      workMaxAgeHours: req.body?.workMaxAgeHours,
      uploadMaxAgeDays: req.body?.uploadMaxAgeDays,
      dryRun: req.body?.dryRun === true,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== API: CNEE 對照區預覽（自動抽取 + 比對結果，供 ③ 標準化預覽顯示） =====
// body: { uploadId, defs }  defs 同 /process 的欄位定義（含 cneeLookup.auto）
// 回傳每檔：{ fileIndex, fileName, blocks, entries:[{mawb, dest, remark, cnee}] }
router.post('/cnee-preview', async (req, res) => {
  try {
    const { uploadId, defs } = req.body || {};
    if (!uploadId || !Array.isArray(defs) || !defs.length) {
      return res.status(400).json({ error: '缺少 uploadId 或欄位定義 defs' });
    }
    const session = uploadSessions.get(uploadId);
    if (!session) return res.status(404).json({ error: '上傳工作階段已過期，請重新上傳' });

    const results = [];
    for (const def of defs) {
      const file = session.files[def.fileIndex];
      if (!file) continue;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(file.path);
      const ws = wb.worksheets[def.sheetIndex || 0];
      if (!ws) continue;
      let rows;
      let rowNumbers = null;
      let merges = null;
      if (Array.isArray(def.editedRows)) {
        // 前端 ② 預覽已編輯的資料（雙擊修改／刪除 CNEE 等），與 ④ 執行時一致。
        // 後端讀不到原檔的合併範圍 → 用前端帶回的（列數不符時前端不會帶 → 安全退化）。
        rows = def.editedRows;
        merges = def.merges || null;
        rowNumbers = Array.isArray(def.rowNumbers) ? def.rowNumbers : null;
      } else {
        rows = [];
        const rowNums = [];
        // ⚠️ 列號要用 eachRow 的第二個參數 rn（ExcelJS 的 row.number），
        //    不是 row.rowNumber —— 後者不存在（undefined），合併儲存格判定會全部失效。
        ws.eachRow((row, rn) => {
          const vals = [];
          for (let c = 1; c <= row.cellCount; c++) vals.push(row.getCell(c).value);
          rows.push(vals);
          rowNums.push(rn);
        });
        rowNumbers = rowNums;
        merges = sheetMerges(ws);
      }
      const recs = standardizeRows(rows, {
        headerRow: def.headerRow,
        firstDataRow: def.firstDataRow,
        fieldMap: def.fieldMap,
        cneeLookup: def.cneeLookup,
        cneeOverrides: def.cneeOverrides,
        fieldOverrides: def.fieldOverrides, // ③ 雙擊修改 MAWB#／DEST／航班號
        merges,
        rowNumbers,
      });
      const blocks = extractCneeLookupArea(rows).filter((b) => b.cnee);
      results.push({
        fileIndex: def.fileIndex,
        fileName: file.originalName,
        blocks: blocks.map((b) => ({ key: b.key, cnee: b.cnee })),
        entries: recs.map((r) => ({
          mawb: r.mawb,
          sourceMawb: r.sourceMawb || '', // ③ 改過 MAWB# 時的原 MAWB（前端用它對回勾選 key）
          dest: r.dest || '',
          remark: r.remark || '',
          cnee: r.cnee || '',
        })),
      });
    }
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== API: 啟動非同步工作流程 =====
// 簡單 job 佇列：序列化執行，避免兩個 job 同時改 master 檔而互相覆蓋
let processQueue = Promise.resolve();
function enqueueProcess(task) {
  const run = processQueue.catch(() => {}).then(task);
  processQueue = run.catch(() => {});
  return run;
}

router.post('/process', async (req, res) => {
  try {
    const { uploadId, defs, concurrency, engine } = req.body || {};
    if (!uploadId || !Array.isArray(defs) || !defs.length) {
      return res.status(400).json({ error: '缺少 uploadId 或欄位定義 defs' });
    }
    // PDF 產生引擎（白名單）：overlay（疊字，新版）｜com（Excel 舊版）；未指定＝伺服器預設（XLS_PDF_ENGINE）
    if (engine !== undefined && engine !== null && engine !== '' && engine !== 'overlay' && engine !== 'com') {
      return res.status(400).json({ error: 'engine 僅支援 overlay 或 com' });
    }
    const session = uploadSessions.get(uploadId);
    if (!session) return res.status(404).json({ error: '上傳工作階段已過期，請重新上傳' });

    const jobId = crypto.randomBytes(8).toString('hex');
    const requestedConcurrency = Number(concurrency);
    const jobConcurrency = Number.isFinite(requestedConcurrency) && requestedConcurrency >= 1
      ? Math.min(4, Math.floor(requestedConcurrency))
      : undefined;
    const controller = new AbortController();
    jobs.set(jobId, {
      progress: 0,
      message: '排隊中...',
      status: 'running',
      result: null,
      error: null,
      controller,
      concurrency: jobConcurrency || 2,
    });
    persistJob(jobId, {
      startedAt: new Date().toISOString(),
      uploadId,
      engine: engine || null,
      recordCount: defs.reduce((n, d) => n + ((d.selectedMawbs || []).length || 0), 0)
    });

    // 非同步執行，不阻塞回應（以佇列序列化，避免同時改動 master 互相覆蓋）
    let lastPersistAt = 0;
    enqueueProcess(async () => {
      try {
        const reportTemplate = path.join(TEMPLATES_DIR, 'shipper-role-summary-2026.xlsx');
        const sliTemplate = path.join(TEMPLATES_DIR, 'cainiao-sli-eli-template.xlsx');
        const reportCopy = path.join(WORK_DIR, `report-${crypto.randomBytes(4).toString('hex')}.xlsx`);
        await fsp.copyFile(reportTemplate, reportCopy);

        const result = await runWorkflow({
          files: session.files,
          defs,
          reportTemplate: reportCopy,
          sliTemplate,
          concurrency: jobConcurrency,
          pdfEngine: engine || undefined,
          signal: controller.signal,
          onProgress: (pct, msg) => {
            const job = jobs.get(jobId);
            if (job) { job.progress = pct; job.message = msg; }
            // 磁碟記錄不用每個 tick 都寫（3 秒一次就夠，重啟後看到的是最後一次快照）
            const now = Date.now();
            if (now - lastPersistAt > 3000) {
              lastPersistAt = now;
              persistJob(jobId);
            }
          },
        });

        // ===== 自動同步：把最新 report 覆寫回 master（下次 run 會包含舊記錄）=====
        let syncWarning = null;
        try {
          if (result.reportPath) {
            await fsp.copyFile(result.reportPath, reportTemplate);
          }
        } catch (syncErr) {
          syncWarning = `Report 已產生，但自動同步回模板失敗：${syncErr.message}。` +
            '請關閉 Excel 中的「shipper-role-summary-2026.xlsx」後再執行，或手動用下載檔取代模板。';
        }

        jobs.set(jobId, {
          progress: 100,
          message: syncWarning ? '完成（但模板同步失敗）' : '完成！',
          status: 'done',
          result: {
            jobId,
            concurrency: jobConcurrency || 2,
            count: result.count,
            zipPaths: result.zipPaths.map((p) => ({ name: path.basename(p), path: p })),
            reportPath: result.reportPath,
            errors: result.errors,
            warnings: result.warnings || [],
            skippedNoCnee: result.skippedNoCnee || 0, // 因缺 CNEE 而「未制作」的筆數
            deduped: result.deduped || 0,             // 同一 MAWB 只留 1 筆 → 被略過的重覆筆數
            duplicates: result.duplicates || [],
            paper: result.paper || null,
            fontOpt: result.fontOpt || null,
            engine: result.engine || null,           // PDF 產生引擎（mode / overlay / com / fallbackReasons）
            fallbackCount: result.fallbackCount || 0, // 退回舊 Excel 引擎的份數
            syncWarning,
            fileResults: result.results || [],
            workDir: result.workDir,
          },
          error: null,
        });
        persistJob(jobId, { finishedAt: new Date().toISOString() });
      } catch (err) {
        // 重啟造成的中斷（controller.abort('restart')）要與「使用者按中止」區分開，
        // 前端才能給出正確的說明（重新執行 vs 已中止）。
        const restartAbort = controller.signal.aborted && controller.signal.reason === 'restart';
        const aborted = controller.signal.aborted;
        const msg = restartAbort
          ? '伺服器重新啟動，這個工作中斷了（請重新執行）'
          : (aborted ? '已中止' : err.message);
        jobs.set(jobId, {
          progress: -1,
          message: msg,
          status: restartAbort ? 'interrupted' : (aborted ? 'cancelled' : 'error'),
          result: null,
          error: msg,
        });
        persistJob(jobId, { finishedAt: new Date().toISOString() });
      }
    });

    res.json({ jobId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ===== API: 中止 job =====
router.post('/cancel/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: '找不到 job' });
  if (job.controller) job.controller.abort();
  job.status = 'cancelled';
  job.message = '已中止';
  job.progress = -1;
  res.json({ ok: true });
});

// ===== API: 輪詢進度 =====
router.get('/status/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (job) {
    return res.json({ progress: job.progress, message: job.message, status: job.status, result: job.result, error: job.error });
  }
  // 記憶體沒有 → 可能是「伺服器重啟過」（job 只存在記憶體）。
  // 從磁碟記錄還原，讓前端能明確說「這個工作中斷了，請重新執行」，而不是 404／無限轉圈。
  const rec = jobStore.load(req.params.jobId);
  if (!rec) return res.status(404).json({ error: '找不到 job' });
  res.json({
    progress: -1,
    message: rec.message || (rec.status === 'running' ? '伺服器重新啟動，這個工作中斷了（請重新執行）' : ''),
    status: rec.status === 'running' ? 'interrupted' : rec.status,
    result: rec.status === 'done' ? rec.result : null,
    error: rec.error || null,
    fromDisk: true
  });
});

// ===== API: 下載產出檔案 =====
// /download/:type/:jobId/:name  type = report | zip
// 安全設計：一律從該 job 的結果中解析實際路徑（擋掉路徑穿越，且 jobId 不可省略）
router.get('/download/:type/:jobId/:name', async (req, res) => {
  try {
    const { type, jobId, name } = req.params;
    // 記憶體沒有（重啟過）→ 退回磁碟記錄，已完成的檔案仍可下載
    const job = jobs.get(jobId) || jobStore.load(jobId);
    let filePath;
    if (type === 'zip') {
      // ZIP 存放在 workflow 建立的 job-XXXXXX 目錄（不是 jobId 目錄），
      // 從 job 結果的 zipPaths 查詢實際路徑
      const zipInfo = ((job && job.result && job.result.zipPaths) || []).find((z) => z.name === name);
      if (zipInfo) filePath = zipInfo.path;
    } else if (type === 'report') {
      // Report 只允許下載該 job 實際產出的 reportPath（basename 必須相符）
      if (job && job.result && job.result.reportPath && path.basename(job.result.reportPath) === name) {
        filePath = job.result.reportPath;
      }
    } else {
      return res.status(400).json({ error: '未知下載類型' });
    }
    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: '檔案不存在或已清理' });
    }
    res.download(filePath, path.basename(filePath));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== API: 取得模板資訊 =====
router.get('/templates', async (req, res) => {
  try {
    const reportPath = path.join(TEMPLATES_DIR, 'shipper-role-summary-2026.xlsx');
    const sliPath = path.join(TEMPLATES_DIR, 'cainiao-sli-eli-template.xlsx');
    res.json({
      reportTemplate: { name: 'Shipper role service - Summary 2026.xlsx', exists: fs.existsSync(reportPath) },
      sliEliTemplate: { name: 'Cainiao Booking Template (SI).xlsm', exists: fs.existsSync(sliPath) },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== API: 直接下載 Report 模板（shipper-role-summary-2026.xlsx） =====
// 此檔就是現行 report 工作檔（執行成功會自動把最新 Report 同步回此檔），
// 供使用者在頁面上「直接取得」此模板檔案。
router.get('/report-template', (req, res) => {
  try {
    const reportPath = path.join(TEMPLATES_DIR, 'shipper-role-summary-2026.xlsx');
    if (!fs.existsSync(reportPath)) {
      return res.status(404).json({ error: 'Report 模板不存在' });
    }
    res.download(reportPath, 'shipper-role-summary-2026.xlsx');
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

