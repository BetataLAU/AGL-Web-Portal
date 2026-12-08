// ===== 模擬裝板：存檔 / 載入模組測試（本機 ＋ 匯出／匯入 ＋ 雲端 API）=====
// 載入 public/js/loadsim/plans.js（純資料邏輯）與 state.js（快照 / 還原），
// 用 stub 的 localStorage / fetch / apiFetch，不需要瀏覽器與伺服器。
// 用法：node scripts/test-loadsim-plans.js
const path = require('path');
const { pathToFileURL } = require('url');

let passCount = 0;
let failCount = 0;

function check(name, ok, extra = '') {
  if (ok) passCount += 1; else failCount += 1;
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' ' + extra : ''}`);
}

// ===== stub：localStorage（failWrites 模擬瀏覽器空間已滿）=====
const storage = new Map();
let failWrites = false;
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    if (failWrites) throw new Error('QuotaExceededError');
    storage.set(key, String(value));
  },
  removeItem: key => storage.delete(key)
};

// ===== stub：apiFetch（雲端 API）與 fetch（/api/auth/me）=====
const calls = [];
let apiResponse = null;
let apiError = null;
globalThis.apiFetch = async (url, options = {}) => {
  calls.push({
    url,
    method: options.method || 'GET',
    body: options.body ? JSON.parse(options.body) : null
  });
  if (apiError) throw new Error(apiError);
  return apiResponse;
};

let sessionUser = null;
globalThis.fetch = async () => ({
  ok: !!sessionUser,
  json: async () => ({ user: sessionUser })
});

// ===== 測試資料 =====
function makeItem(over) {
  return Object.assign({
    id: 1, name: 'Ctn', mawb: '', dims: { l: 120, w: 100, h: 100 }, weight: 100,
    color: '#2563eb', orient: 0, x: 0, y: 0, z: 0, placed: true, staged: false
  }, over || {});
}

const BOARD_SNAPSHOT = {
  app: 'agl-loadsim',
  version: 1,
  savedAt: '2026-11-07T07:30:00.000Z',
  unit: 'cm',
  uldCode: 'Q7-00',
  plateType: 'thin',
  items: [
    makeItem({ id: 1, name: 'A', weight: 1000, x: 0, y: 0, z: 0 }),
    makeItem({ id: 2, name: 'B', weight: 500, x: 120, y: 0, z: 0 }),
    makeItem({ id: 3, name: 'C', weight: 300, staged: true }),
    makeItem({ id: 4, name: 'D', weight: 200, placed: false })
  ],
  allowOverhang: true,
  requireSupport: true,
  supportMinPct: 50,
  supportAreaEnabled: true,
  itemMaxKg: 1000,
  itemMaxEnabled: true,
  specOverrides: {},
  seq: 5
};

(async () => {
  console.log('===== 模擬裝板系統：存檔 / 載入模組測試 =====\n');

  const baseUrl = pathToFileURL(path.join(__dirname, '..', 'public', 'js')).href;
  const plans = await import(`${baseUrl}/loadsim/plans.js`);
  const stateModule = await import(`${baseUrl}/loadsim/state.js`);
  const specModule = await import(`${baseUrl}/loadsim/uld-specs.js`);
  const state = stateModule.loadsimState;

  // ===== 1. 快照 / 還原（state.js）=====
  state.items = BOARD_SNAPSHOT.items.map(item => Object.assign({}, item, { dims: Object.assign({}, item.dims) }));
  state.unit = 'in';
  state.uldCode = 'Q7-00';
  state.plateType = 'thick';
  state.specOverrides = { 'Q7-00': { baseL: 320, baseW: 245, heightCm: 300, maxGrossKg: 6804, tareKg: 120 } };
  state.seq = 5;

  const snapshot = stateModule.loadsimSnapshot();
  check('1.1 快照帶 app / version / savedAt（version 2＝多 ULD）',
    snapshot.app === 'agl-loadsim' && snapshot.version === 2 && !!snapshot.savedAt);
  check('1.1b 快照帶 units（1–4 塊）與 activeUnitId',
    Array.isArray(snapshot.units) && snapshot.units.length === 1 &&
    snapshot.units[0].uldCode === 'Q7-00' && snapshot.activeUnitId === 1,
    `units=${snapshot.units.length} active=${snapshot.activeUnitId}`);
  check('1.2 快照包含板型、板底、單位與 4 筆貨物',
    snapshot.uldCode === 'Q7-00' && snapshot.plateType === 'thick' && snapshot.unit === 'in' && snapshot.items.length === 4);

  snapshot.items[0].weight = 9999;
  check('1.3 快照是深拷貝（改快照不影響目前狀態）', state.items[0].weight === 1000);
  snapshot.items[0].weight = 1000;

  state.items = [];
  state.unit = 'cm';
  state.uldCode = 'A1';
  state.plateType = 'thin';
  state.specOverrides = {};
  const applied = stateModule.loadsimApplySnapshot(snapshot);
  check('1.4 套用快照 → 板型 / 板底 / 單位還原',
    applied === true && state.uldCode === 'Q7-00' && state.plateType === 'thick' && state.unit === 'in');
  check('1.5 貨物尺寸與擺位完整還原',
    state.items.length === 4 && state.items[1].x === 120 && state.items[2].staged === true && state.items[3].placed === false);
  check('1.6 板型設定覆蓋值（specOverrides）也還原',
    !!state.specOverrides['Q7-00'] && state.specOverrides['Q7-00'].heightCm === 300);
  check('1.7 seq 大於最大 id（新增貨物不會撞號）', state.seq >= 5, String(state.seq));

  stateModule.loadsimApplySnapshot({
    uldCode: 'Q7-00',
    items: [
      { name: 'X', dims: { l: 10, w: 10, h: 10 }, weight: 1 },
      { name: 'Y', dims: { l: 10, w: 10, h: 10 }, weight: 1 },
      { id: 1, name: 'Z', dims: { l: 10, w: 10, h: 10 }, weight: 1 }
    ]
  });
  const repairedIds = state.items.map(item => item.id);
  check('1.8 缺 id / 重複 id → 自動重新配號',
    repairedIds.length === 3 && new Set(repairedIds).size === 3 && repairedIds.every(id => id > 0),
    repairedIds.join(','));

  // ===== 2. 彙總 / 名稱 / 清單說明 =====
  const summary = plans.loadsimPlanSummary(BOARD_SNAPSHOT);
  const q7Spec = specModule.loadsimGetSpec('Q7-00', {}, { plateType: 'thin' });
  check('2.1 彙總：板上 2 件、總筆數 4、暫存 1、待裝 1',
    summary.boardCount === 2 && summary.itemCount === 4 && summary.stagedCount === 1 && summary.pendingCount === 1,
    `${summary.boardCount}/${summary.itemCount}/${summary.stagedCount}/${summary.pendingCount}`);
  check('2.2 重量只算板上的貨（1000 + 500）', summary.totalKg === 1500, String(summary.totalKg));
  check('2.3 總重＝板上重量 + 板重（tare）',
    summary.grossKg === 1500 + (Number(q7Spec.tareKg) || 0),
    `gross=${summary.grossKg} tare=${q7Spec.tareKg}`);
  check('2.4 容積利用率 > 0', summary.utilizationPct > 0, `${summary.utilizationPct}%`);

  const defaultName = plans.loadsimPlanDefaultName(BOARD_SNAPSHOT);
  check('2.5 預設名稱＝板型＋儲存時間', /^Q7-00 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(defaultName), defaultName);
  check('2.6 名稱收斂空白並截到 60 字',
    plans.loadsimNormalizePlanName('  板   A  ') === '板 A' &&
    plans.loadsimNormalizePlanName('x'.repeat(80)).length === 60);

  const meta = plans.loadsimPlanMetaText({
    uldCode: 'Q7-00', boardCount: 2, totalKg: 1500, utilizationPct: 59.4, savedAt: '2026-11-07T07:30:00.000Z'
  });
  check('2.7 清單說明含板型 / 件數 / 重量 / 利用率 / 時間',
    meta.includes('Q7-00') && meta.includes('2 件') && meta.includes('1500.0 kg') && meta.includes('利用率 59%'),
    meta);

  // ===== 3. 本機存檔（localStorage）=====
  storage.delete(plans.LOADSIM_PLANS_KEY);
  const savedA = plans.loadsimLocalSavePlan('板 A', BOARD_SNAPSHOT);
  check('3.1 存到本機 → 回傳紀錄（id / name / summary）',
    !!savedA && savedA.name === '板 A' && savedA.id === 1 && savedA.summary.boardCount === 2,
    savedA ? `id=${savedA.id}` : 'null');
  check('3.2 本機清單 1 筆', plans.loadsimLocalPlans().length === 1);

  savedA.snapshot.items[0].weight = 7777;
  check('3.3 本機存檔是深拷貝（改回傳值不影響已存的）',
    plans.loadsimLocalPlans()[0].snapshot.items[0].weight === 1000);

  const savedA2 = plans.loadsimLocalSavePlan('板 A', Object.assign({}, BOARD_SNAPSHOT, { uldCode: 'A1' }));
  const afterOverwrite = plans.loadsimLocalPlans();
  check('3.4 同名存檔＝覆蓋（仍 1 筆、id 不變、板型更新）',
    afterOverwrite.length === 1 && afterOverwrite[0].id === savedA.id && afterOverwrite[0].summary.uldCode === 'A1',
    afterOverwrite.map(p => p.name).join(','));

  plans.loadsimLocalSavePlan('板 B', Object.assign({}, BOARD_SNAPSHOT, { savedAt: '2026-11-07T08:00:00.000Z' }));
  const twoPlans = plans.loadsimLocalPlans();
  check('3.5 不同名稱 → 2 筆，新的排前面', twoPlans.length === 2 && twoPlans[0].name === '板 B',
    twoPlans.map(p => p.name).join(','));

  const gotA = plans.loadsimLocalGetPlan(savedA.id);
  check('3.6 取得單筆（含 snapshot）', !!gotA && gotA.snapshot.items.length === 4);
  check('3.7 改名（會去頭尾空白）',
    plans.loadsimLocalRenamePlan(savedA.id, '  板 A 改  ') &&
    plans.loadsimLocalPlans().some(plan => plan.id === savedA.id && plan.name === '板 A 改'));
  check('3.8 刪除', plans.loadsimLocalDeletePlan(savedA.id) && plans.loadsimLocalPlans().length === 1);
  check('3.9 刪除不存在的 id → false', plans.loadsimLocalDeletePlan(9999) === false);

  storage.delete(plans.LOADSIM_PLANS_KEY);
  const origWarn = console.warn;
  console.warn = () => {};
  for (let i = 0; i < 35; i += 1) {
    plans.loadsimLocalSavePlan(`P${i}`, Object.assign({}, BOARD_SNAPSHOT, {
      savedAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString()
    }));
  }
  const capped = plans.loadsimLocalPlans();
  check('3.10 超過上限 30 份 → 只留最新 30（最舊的 P0–P4 被丟掉）',
    capped.length === 30 && !capped.some(plan => plan.name === 'P0'), `${capped.length} 筆`);

  failWrites = true;
  check('3.11 瀏覽器空間已滿 → 回傳 null（不拋錯）', plans.loadsimLocalSavePlan('滿了', BOARD_SNAPSHOT) === null);
  failWrites = false;
  console.warn = origWarn;

  // ===== 4. 匯出 / 匯入 JSON =====
  const exportFile = plans.loadsimBuildExportFile('板 A', BOARD_SNAPSHOT);
  check('4.1 匯出檔名 loadsim-<板型>-<時間>.json',
    /^loadsim-Q7-00-\d{12}\.json$/.test(exportFile.fileName), exportFile.fileName);
  check('4.2 匯出內容含 app / name / summary / snapshot',
    exportFile.payload.app === 'agl-loadsim' && exportFile.payload.name === '板 A' &&
    exportFile.payload.snapshot.items.length === 4 && exportFile.payload.summary.boardCount === 2);

  const imported = plans.loadsimParseImport(JSON.stringify(exportFile.payload));
  check('4.3 匯入匯出檔 → 還原 snapshot 與名稱',
    imported.snapshot.items.length === 4 && imported.name === '板 A');

  const bareImported = plans.loadsimParseImport(JSON.stringify(BOARD_SNAPSHOT));
  check('4.4 直接匯入 snapshot（沒有外層包裝）也接受',
    bareImported.snapshot.items.length === 4 && bareImported.name.startsWith('Q7-00'), bareImported.name);

  let badJson = false;
  try { plans.loadsimParseImport('not json'); } catch (err) { badJson = /JSON/.test(err.message); }
  check('4.5 非 JSON 檔 → 拋錯（訊息含 JSON）', badJson);

  let noItems = false;
  try { plans.loadsimParseImport('{"hello":"world"}'); } catch (err) { noItems = /貨物清單/.test(err.message); }
  check('4.6 沒有 items → 拋錯（訊息說明缺少貨物清單）', noItems);

  // ===== 5. 雲端存檔（API 呼叫；不連伺服器）=====
  sessionUser = null;
  check('5.1 未登入 → loadsimFetchSession 回 null', (await plans.loadsimFetchSession()) === null);

  sessionUser = { user_id: 'admin', role: 'admin', display_name: '系統管理員' };
  const session = await plans.loadsimFetchSession();
  check('5.2 已登入 → 回傳使用者', !!session && session.user_id === 'admin');
  check('5.3 admin / staff 可用雲端，customer 與未登入不行',
    plans.loadsimCanUseCloud(session) &&
    plans.loadsimCanUseCloud({ role: 'staff' }) &&
    !plans.loadsimCanUseCloud({ role: 'customer' }) &&
    !plans.loadsimCanUseCloud(null));

  calls.length = 0;
  apiResponse = {
    data: [{
      id: 7, name: '雲端板', uld_code: 'Q7-00', plate_type: 'thick', item_count: 4, board_count: 2,
      total_kg: 1500, gross_kg: 1620, utilization_pct: 59.4, saved_at: '2026-11-07T07:30:00.000Z',
      created_by: 'admin'
    }]
  };
  const cloudList = await plans.loadsimCloudList();
  check('5.4 雲端清單 → 轉成前端欄位（板型 / 件數 / 重量）',
    cloudList.length === 1 && cloudList[0].uldCode === 'Q7-00' &&
    cloudList[0].boardCount === 2 && cloudList[0].totalKg === 1500,
    cloudList.length ? `${cloudList[0].uldCode}/${cloudList[0].boardCount}` : 'empty');
  check('5.5 雲端清單＝GET /api/loadsim/plans',
    calls[0] && calls[0].url === '/api/loadsim/plans' && calls[0].method === 'GET',
    calls[0] ? `${calls[0].method} ${calls[0].url}` : 'no call');

  calls.length = 0;
  apiResponse = { data: { id: 7, name: '雲端板', saved_at: '2026-11-07T07:30:00.000Z', snapshot: BOARD_SNAPSHOT } };
  const cloudOne = await plans.loadsimCloudGet(7);
  check('5.6 雲端單筆帶回 snapshot', !!cloudOne && cloudOne.snapshot.items.length === 4 && calls[0].url === '/api/loadsim/plans/7');

  calls.length = 0;
  apiResponse = { data: { id: 9, name: '板 A', uld_code: 'Q7-00', plate_type: 'thin', item_count: 4, board_count: 2, total_kg: 1500, gross_kg: 1620, utilization_pct: 59.4, saved_at: '2026-11-07T07:30:00.000Z' } };
  await plans.loadsimCloudSave({ name: '板 A', snapshot: BOARD_SNAPSHOT });
  check('5.7 沒有 id → POST 新增（自動帶 summary）',
    calls[0] && calls[0].method === 'POST' && calls[0].url === '/api/loadsim/plans' &&
    calls[0].body.name === '板 A' && calls[0].body.summary.boardCount === 2,
    calls[0] ? `${calls[0].method} ${calls[0].url}` : 'no call');

  calls.length = 0;
  await plans.loadsimCloudSave({ id: 7, name: '板 A', snapshot: BOARD_SNAPSHOT });
  check('5.8 有 id → PUT 覆蓋',
    calls[0] && calls[0].method === 'PUT' && calls[0].url === '/api/loadsim/plans/7',
    calls[0] ? `${calls[0].method} ${calls[0].url}` : 'no call');

  calls.length = 0;
  await plans.loadsimCloudRename(7, '改名後');
  check('5.9 雲端改名只送 name（不重傳 snapshot）',
    calls[0] && calls[0].method === 'PUT' && calls[0].body.name === '改名後' && calls[0].body.snapshot === undefined);

  calls.length = 0;
  await plans.loadsimCloudDelete(7);
  check('5.10 雲端刪除＝DELETE /api/loadsim/plans/7',
    calls[0] && calls[0].method === 'DELETE' && calls[0].url === '/api/loadsim/plans/7');

  apiError = '請先登入';
  let cloudThrew = false;
  try { await plans.loadsimCloudList(); } catch (err) { cloudThrew = /請先登入/.test(err.message); }
  check('5.11 雲端 API 失敗 → 錯誤往上拋（UI 顯示訊息）', cloudThrew);
  apiError = null;

  // ===== 6. 靜態檢查（HTML 按鈕 / CSS / 後端掛載 / 資料表）=====
  const fs = require('fs');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'loadsim.css'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(root, 'db', 'database.js'), 'utf8');
  const loadsimSrc = fs.readFileSync(path.join(root, 'public', 'js', 'loadsim.js'), 'utf8');
  check('6.1 index.html 有「存檔 / 我的存檔」按鈕',
    html.includes('id="loadsim-btn-plan-save"') && html.includes('id="loadsim-btn-plan-open"'));
  check('6.2 loadsim.js 有綁定兩個按鈕的事件',
    loadsimSrc.includes("document.getElementById('loadsim-btn-plan-save')") &&
    loadsimSrc.includes("document.getElementById('loadsim-btn-plan-open')") &&
    loadsimSrc.includes('openSavePlanModal') && loadsimSrc.includes('openPlanListModal'));
  check('6.3 loadsim.css 有存檔清單樣式',
    css.includes('.loadsim-plan-list') && css.includes('.loadsim-plan-row') && css.includes('.loadsim-plan-empty'));
  check('6.4 server.js 掛載 /api/loadsim（admin / staff）',
    /app\.use\('\/api\/loadsim',\s*requireRole\('admin', 'staff'\)/.test(serverSrc));
  check('6.5 database.js 建 loadsim_plans 表（含 snapshot 與 saved_at）',
    /CREATE TABLE IF NOT EXISTS loadsim_plans/.test(dbSrc) && dbSrc.includes('snapshot TEXT') && dbSrc.includes('saved_at TEXT'));
  check('6.6 index.html 有 ULD 分頁列（#loadsim-ulds-list / 新增 ULD 按鈕）',
    html.includes('id="loadsim-ulds-list"') && html.includes('id="loadsim-uld-add"'));
  check('6.7 loadsim.css 有 ULD 分頁樣式（.loadsim-uld-tab / 迷你俯視圖）',
    css.includes('.loadsim-uld-tab') && css.includes('.loadsim-uld-top') && css.includes('.loadsim-uld-add'));
  check('6.8 loadsim.js 有切換／新增／移除 ULD 的處理',
    loadsimSrc.includes('renderUldTabs') && loadsimSrc.includes('switchActiveUnit') &&
    loadsimSrc.includes('addUnitFromButton') && loadsimSrc.includes('removeUnitWithConfirm'));

  // ===== 7. 多 ULD（同一時間 1–4 塊）=====
  const mk = over => Object.assign({
    name: 'C', mawb: '', dims: { l: 100, w: 100, h: 100 }, weight: 100,
    color: '#2563eb', orient: 0, x: 0, y: 0, z: 0, placed: false, staged: false
  }, over || {});
  const MULTI_SNAPSHOT = {
    app: 'agl-loadsim',
    version: 2,
    savedAt: '2026-12-08T02:00:00.000Z',
    unit: 'cm',
    uldCode: 'A1',
    plateType: 'thick',
    units: [
      { id: 1, uldCode: 'Q7-00', plateType: 'thin', specOverrides: { 'Q7-00': { maxGrossKg: 5000 } } },
      { id: 2, uldCode: 'A1', plateType: 'thick', specOverrides: {} },
      { id: 3, uldCode: 'Q3-00', plateType: 'thin', specOverrides: {} }
    ],
    activeUnitId: 2,
    items: [
      mk({ id: 1, unitId: 1, placed: true, weight: 1000 }),
      mk({ id: 2, unitId: 2, placed: true, weight: 500 }),
      mk({ id: 3, unitId: 2, weight: 100 }),
      mk({ id: 4, unitId: 3, weight: 200 })
    ],
    allowOverhang: true,
    requireSupport: true,
    supportMinPct: 50,
    supportAreaEnabled: true,
    itemMaxKg: 1000,
    itemMaxEnabled: true,
    seq: 5
  };

  stateModule.loadsimApplySnapshot(MULTI_SNAPSHOT);
  check('7.1 套用 version 2 快照 → 3 塊 ULD、作用中的 ULD 與貨物歸屬都還原',
    state.units.length === 3 && state.activeUnitId === 2 &&
    state.units[0].uldCode === 'Q7-00' && state.units[2].uldCode === 'Q3-00' &&
    state.items.find(item => item.id === 3).unitId === 2 && state.items.find(item => item.id === 1).unitId === 1,
    `units=${state.units.length} active=${state.activeUnitId}`);
  check('7.2 作用中的 ULD 只看到自己的貨物（2 件，1 件待裝）',
    stateModule.loadsimActiveItems().length === 2 &&
    stateModule.loadsimPendingItems().length === 1 &&
    stateModule.loadsimBoardItems().length === 1);
  check('7.3 各塊 ULD 的板型覆寫值互不干擾',
    stateModule.loadsimUnitById(1).specOverrides['Q7-00'].maxGrossKg === 5000 &&
    Object.keys(stateModule.loadsimUnitById(2).specOverrides).length === 0 &&
    Object.keys(state.specOverrides).length === 0);

  const added = stateModule.loadsimAddUnit();
  check('7.4 新增 ULD → 第 4 塊並切換過去（沿用目前板型）',
    !!added && added.id === 4 && state.units.length === 4 &&
    state.activeUnitId === 4 && added.uldCode === 'A1');
  check('7.5 已達 4 塊上限 → 不能再新增',
    stateModule.loadsimCanAddUnit() === false && stateModule.loadsimAddUnit() === null);

  const removed = stateModule.loadsimRemoveUnit(2);
  const unitIds = state.units.map(unit => unit.id);
  check('7.6 移除 ULD → 上面的貨物一併刪除、id 重新連續',
    removed === true && state.units.length === 3 && unitIds.join(',') === '1,2,3' &&
    !state.items.some(item => item.id === 2 || item.id === 3),
    `units=${unitIds.join(',')} items=${state.items.map(item => item.id).join(',')}`);
  check('7.7 移除後作用中的 ULD 仍存在（不會指到已刪除的）',
    state.units.some(unit => unit.id === state.activeUnitId));
  check('7.8 最後一塊不可移除', (() => {
    stateModule.loadsimSetActiveUnit(state.units[0].id);
    while (state.units.length > 1) stateModule.loadsimRemoveUnit(state.units[state.units.length - 1].id);
    return stateModule.loadsimRemoveUnit(state.units[0].id) === false && state.units.length === 1;
  })());

  // 舊版（version 1，沒有 units）→ 1 塊 ULD、貨物全部歸第 1 塊（向後相容）
  stateModule.loadsimApplySnapshot(BOARD_SNAPSHOT);
  check('7.9 舊版快照（version 1）→ 1 塊 ULD，貨物 unitId 全部補成 1',
    state.units.length === 1 && state.activeUnitId === 1 &&
    state.items.every(item => item.unitId === 1),
    `units=${state.units.length}`);

  // 超過上限的快照 → 只留前 4 塊
  stateModule.loadsimApplySnapshot(Object.assign({}, MULTI_SNAPSHOT, {
    units: MULTI_SNAPSHOT.units.concat([
      { id: 4, uldCode: 'A3', plateType: 'thin', specOverrides: {} },
      { id: 5, uldCode: 'A4-00', plateType: 'thin', specOverrides: {} }
    ])
  }));
  check('7.10 快照塞 5 塊 → 只保留 4 塊（上限）', state.units.length === 4,
    `units=${state.units.length}`);

  // 快照 v2 的頂層欄位仍等於「作用中的 ULD」→ 舊版前端／雲端清單讀得到
  const multiSnap = stateModule.loadsimSnapshot();
  check('7.11 快照 v2 頂層 uldCode / plateType / specOverrides 同步作用中的 ULD',
    multiSnap.uldCode === 'A1' && multiSnap.plateType === 'thick' &&
    multiSnap.units.length === 4 && multiSnap.activeUnitId === 2,
    `${multiSnap.uldCode}/${multiSnap.plateType}`);

  // 多 ULD 彙總（存檔清單）：全部 ULD 合計
  const multiSummary = plans.loadsimPlanSummary(MULTI_SNAPSHOT);
  check('7.12 多 ULD 彙總：合計件數／重量，並帶 ULD 數與各塊代碼',
    multiSummary.itemCount === 4 && multiSummary.boardCount === 2 &&
    multiSummary.pendingCount === 2 && multiSummary.unitCount === 3 &&
    multiSummary.unitCodes.join(',') === 'Q7-00,A1,Q3-00' &&
    multiSummary.totalKg === 1500,
    JSON.stringify({ itemCount: multiSummary.itemCount, boardCount: multiSummary.boardCount, totalKg: multiSummary.totalKg }));
  check('7.13 多 ULD 清單說明會標「n 板」',
    plans.loadsimPlanMetaText(multiSummary).includes('3 板'),
    plans.loadsimPlanMetaText(multiSummary));

  // 復原（Undo）：一次還原全部 ULD 設定＋貨物
  stateModule.loadsimApplySnapshot(MULTI_SNAPSHOT);
  const beforeUndoUnits = state.units.length;
  stateModule.loadsimPushHistory();
  stateModule.loadsimAddUnit();
  const afterAddUnits = state.units.length;
  stateModule.loadsimUndo();
  check('7.14 復原（Ctrl+Z）會把新增的 ULD 一起還原',
    afterAddUnits === beforeUndoUnits + 1 && state.units.length === beforeUndoUnits,
    `${beforeUndoUnits}→${afterAddUnits}→${state.units.length}`);

  // ===== 8. 存檔＝整個工作區：全部 1–4 塊 ULD 都在同 1 份存檔／同 1 個檔 =====
  stateModule.loadsimApplySnapshot(MULTI_SNAPSHOT);
  const liveSnapshot = stateModule.loadsimSnapshot();
  check('8.1 現場快照含 3 塊 ULD 與全部貨物（存檔不會只存作用中的那塊）',
    liveSnapshot.version === 2 && liveSnapshot.units.length === 3 &&
    liveSnapshot.items.length === 4 && liveSnapshot.activeUnitId === 2,
    `units=${liveSnapshot.units.length} items=${liveSnapshot.items.length}`);

  check('8.2 多 ULD 板型代碼清單來自 snapshot.units',
    plans.loadsimSnapshotUnitCodes(MULTI_SNAPSHOT).join(',') === 'Q7-00,A1,Q3-00' &&
    plans.loadsimSnapshotUnitCodes(BOARD_SNAPSHOT).join(',') === 'Q7-00',
    plans.loadsimSnapshotUnitCodes(MULTI_SNAPSHOT).join(','));

  const multiName = plans.loadsimPlanDefaultName(liveSnapshot);
  check('8.3 多 ULD 預設名稱帶全部板型（Q7-00+A1+Q3-00）',
    /^Q7-00\+A1\+Q3-00 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(multiName), multiName);

  const multiExport = plans.loadsimBuildExportFile('三塊板', liveSnapshot);
  check('8.4 匯出檔名含全部板型（仍是單一 JSON 檔）',
    /^loadsim-Q7-00-A1-Q3-00-\d{12}\.json$/.test(multiExport.fileName), multiExport.fileName);
  check('8.5 匯出的 payload 只有 1 份 snapshot，內含 3 塊 ULD 與 4 件貨物',
    multiExport.payload.snapshot.units.length === 3 &&
    multiExport.payload.snapshot.items.length === 4 &&
    multiExport.payload.summary.unitCount === 3 &&
    multiExport.payload.snapshot.activeUnitId === 2);

  const multiImported = plans.loadsimParseImport(JSON.stringify(multiExport.payload));
  stateModule.loadsimApplySnapshot(multiImported.snapshot);
  check('8.6 匯入同一個檔 → 3 塊 ULD 與貨物歸屬全部還原',
    state.units.length === 3 && state.items.length === 4 &&
    state.units.map(unit => unit.uldCode).join(',') === 'Q7-00,A1,Q3-00' &&
    state.items.find(item => item.id === 1).unitId === 1 &&
    state.items.find(item => item.id === 3).unitId === 2 &&
    state.items.find(item => item.id === 4).unitId === 3,
    `units=${state.units.length} items=${state.items.length}`);

  storage.delete(plans.LOADSIM_PLANS_KEY);
  plans.loadsimLocalSavePlan('三塊板', stateModule.loadsimSnapshot());
  const localMulti = plans.loadsimLocalPlans();
  check('8.7 本機存檔一樣只留 1 筆（不是每塊 ULD 各一筆），內含 3 塊',
    localMulti.length === 1 && localMulti[0].snapshot.units.length === 3 &&
    localMulti[0].summary.unitCount === 3,
    `${localMulti.length} 筆`);

  calls.length = 0;
  apiResponse = {
    data: {
      id: 11, name: '三塊板', uld_code: 'Q7-00 ×3', plate_type: 'thick', unit_count: 3,
      item_count: 4, board_count: 2, total_kg: 1500, gross_kg: 1620, utilization_pct: 59.4,
      saved_at: '2026-12-08T02:00:00.000Z'
    }
  };
  const cloudSaved = await plans.loadsimCloudSave({ name: '三塊板', snapshot: stateModule.loadsimSnapshot() });
  check('8.8 雲端存檔只發 1 次請求，body 內含 3 塊 ULD 與全部貨物',
    calls.length === 1 && calls[0].method === 'POST' &&
    calls[0].body.snapshot.units.length === 3 && calls[0].body.snapshot.items.length === 4 &&
    calls[0].body.summary.unitCount === 3,
    calls.length ? `${calls.length} 次 ${calls[0].method} ${calls[0].url}` : 'no call');
  check('8.9 雲端回應的 unit_count → 清單顯示「3 板」',
    !!cloudSaved && cloudSaved.unitCount === 3 &&
    plans.loadsimPlanMetaText(cloudSaved).includes('3 板'),
    cloudSaved ? plans.loadsimPlanMetaText(cloudSaved) : 'null');

  // ===== 9. 靜態檢查：存檔＝整個工作區（文案 / 後端欄位）=====
  const routeSrc = fs.readFileSync(path.join(root, 'routes', 'loadsim.js'), 'utf8');
  check('9.1 後端 loadsim_plans 有 unit_count（新建表＋舊 DB ALTER）',
    dbSrc.includes('unit_count INTEGER DEFAULT 1') &&
    /ALTER TABLE loadsim_plans ADD COLUMN unit_count/.test(dbSrc));
  check('9.2 後端 INSERT / UPDATE / 清單都帶 unit_count',
    /INSERT INTO loadsim_plans[\s\S]*unit_count/.test(routeSrc) &&
    /SET name = \?, uld_code = \?, plate_type = \?, unit_count = \?/.test(routeSrc) &&
    /SELECT id, name, uld_code, plate_type, unit_count/.test(routeSrc));
  check('9.3 存檔視窗文案說明「全部 ULD 存成同一份」',
    loadsimSrc.includes('儲存整份工作區（全部 ULD）') &&
    loadsimSrc.includes('目前工作區的全部 ULD') &&
    loadsimSrc.includes('loadsimUnitLabelText'));
  check('9.4 匯出按鈕改為「全部 ULD（1 個 JSON 檔）」',
    loadsimSrc.includes('匯出全部 ULD（1 個 JSON 檔）'));

  console.log(`\n===== 完成：PASS ${passCount} / FAIL ${failCount} =====`);
  if (failCount > 0) process.exitCode = 1;
})().catch((err) => {
  console.error('測試執行失敗：', err);
  process.exitCode = 1;
});

