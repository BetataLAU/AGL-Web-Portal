// ===== 模擬裝板：狀態管理（貨物清單 / 單位 / 板型 / localStorage 暫存 / 復原）=====
// 2026-12-08：支援「同一時間處理 1–4 塊 ULD」。
//   - loadsimState.units        = 每塊 ULD 的設定（板型代碼／板底／板型覆寫值），最多 4 塊
//   - loadsimState.activeUnitId = 目前主畫布顯示（操作）的那一塊
//   - loadsimState.items        = 全部貨物（每件用 unitId 記「在哪一塊 ULD」；待裝＝null）
// 為了不讓既有模組全部改寫，uldCode / plateType / specOverrides 用 getter/setter
// 直接指向「目前作用中的 ULD」——原本的程式碼（含測試）讀寫這三個欄位都不用改。
import { loadsimDimsOf, loadsimOrientCount, loadsimIsFlatOrient, loadsimNextOrient } from './geometry.js';

export const LOADSIM_STORAGE_KEY = 'loadsim-state-v1';
// 一個工作區最多同時處理 4 塊 ULD
export const LOADSIM_ULD_LIMIT = 4;
export const LOADSIM_ULD_DEFAULT_CODE = 'Q7-00';

// 貨物配色（循環分配；跟主題色系一致）
export const LOADSIM_COLORS = [
  '#2563eb', '#0ea5e9', '#16a34a', '#f59e0b',
  '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6'
];

function createUnit(id, options = {}) {
  return {
    id: Number(id) || 1,
    uldCode: typeof options.uldCode === 'string' && options.uldCode ? options.uldCode : LOADSIM_ULD_DEFAULT_CODE,
    // 板底 ring track 類型：'thin' 薄板（預設）／'thick' 厚板
    plateType: options.plateType === 'thick' ? 'thick' : 'thin',
    specOverrides: options.specOverrides && typeof options.specOverrides === 'object'
      ? JSON.parse(JSON.stringify(options.specOverrides))
      : {}
  };
}

function createDefaultState() {
  return {
    unit: 'cm',
    // 每一塊 ULD 的設定（板型／板底／板型覆寫值）；1–4 塊
    units: [createUnit(1)],
    activeUnitId: 1,
    items: [],
    selectedId: null,
    // 預設「允許超出輪廓」但會標紅並提示（需求：要看得到超出多少）；
    // 切到嚴格模式後，超出就放不進去。
    allowOverhang: true,
    requireSupport: true,
    // 上貨需壓在下方貨物上的最低面積比例（%）：預設 50%
    supportMinPct: 50,
    // 「上貨需壓在下方貨物 X% 面積」是否啟用（取消勾選＝只要有支撐即可，不看面積比例）
    supportAreaEnabled: true,
    itemMaxKg: 1000,
    // 「單件重量上限」是否啟用（取消勾選＝不檢查單件重量）
    itemMaxEnabled: true,
    // 「不可以 up-side-down」全域開關（2026-12-09 起預設「開」＝貨物預設不可以倒置）；
    // 勾選＝所有貨物只能貼平旋轉（逐件的 item.noUpsideDown 會一起被設定，新增貨物也沿用這個值）
    noUpsideDown: true,
    seq: 1
  };
}

export const loadsimState = createDefaultState();

// 目前作用中的 ULD（找不到時退回第一塊，避免壞資料讓整個模組爆掉）
export function loadsimActiveUnit() {
  const units = Array.isArray(loadsimState.units) && loadsimState.units.length
    ? loadsimState.units
    : [createUnit(1)];
  return units.find(unit => Number(unit.id) === Number(loadsimState.activeUnitId)) || units[0];
}

export function loadsimUnitList() {
  return Array.isArray(loadsimState.units) ? loadsimState.units : [];
}

export function loadsimUnitById(id) {
  return loadsimUnitList().find(unit => Number(unit.id) === Number(id)) || null;
}

// 舊程式碼（與既有測試）直接讀寫這三個欄位 → 一律轉到「目前作用中的 ULD」
Object.defineProperties(loadsimState, {
  uldCode: {
    enumerable: true,
    get() { return loadsimActiveUnit().uldCode; },
    set(value) {
      const unit = loadsimActiveUnit();
      if (typeof value === 'string' && value) unit.uldCode = value;
    }
  },
  plateType: {
    enumerable: true,
    get() { return loadsimActiveUnit().plateType === 'thick' ? 'thick' : 'thin'; },
    set(value) {
      loadsimActiveUnit().plateType = value === 'thick' ? 'thick' : 'thin';
    }
  },
  specOverrides: {
    enumerable: true,
    get() {
      const unit = loadsimActiveUnit();
      if (!unit.specOverrides || typeof unit.specOverrides !== 'object') unit.specOverrides = {};
      return unit.specOverrides;
    },
    set(value) {
      loadsimActiveUnit().specOverrides = value && typeof value === 'object' ? value : {};
    }
  }
});

const listeners = new Set();
let history = [];
const HISTORY_LIMIT = 40;
let saveTimer = null;

export function loadsimOnChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function loadsimEmit() {
  listeners.forEach(fn => {
    try { fn(); } catch (err) { console.error('[loadsim] listener failed:', err); }
  });
}

// ===== 復原（Undo）=====
// 一次記住「全部 ULD 設定＋貨物」，復原時整組還原（含目前作用中的 ULD）
export function loadsimPushHistory() {
  history.push(JSON.stringify({
    units: JSON.parse(JSON.stringify(loadsimUnitList())),
    activeUnitId: loadsimState.activeUnitId,
    items: loadsimState.items
  }));
  if (history.length > HISTORY_LIMIT) history.shift();
}

export function loadsimCanUndo() {
  return history.length > 0;
}

export function loadsimUndo() {
  if (!history.length) return false;
  const snapshot = history.pop();
  try {
    const parsed = JSON.parse(snapshot);
    if (Array.isArray(parsed)) {
      // 舊格式（只記貨物）→ 套回目前作用中的 ULD
      loadsimState.items = parsed;
    } else {
      if (Array.isArray(parsed.units) && parsed.units.length) {
        loadsimState.units = parsed.units.map((unit, index) => sanitizeUnit(unit, index));
      }
      if (isFinite(Number(parsed.activeUnitId))) loadsimState.activeUnitId = Number(parsed.activeUnitId);
      if (Array.isArray(parsed.items)) loadsimState.items = parsed.items;
    }
    loadsimState.selectedId = null;
    loadsimEnsureUnits();
    // 復原後可能回到「id 比 seq 還大」的清單（例如剛載入過別份存檔）→ 重算 seq，避免新增貨物撞 id
    const maxId = loadsimState.items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
    loadsimState.seq = Math.max(loadsimState.seq, maxId + 1);
    loadsimFixItemUnits();
    loadsimSave();
    loadsimEmit();
    return true;
  } catch (err) {
    console.error('[loadsim] undo failed:', err);
    return false;
  }
}

// ===== 快照（自動暫存 / 本機存檔 / 匯出 JSON / 雲端存檔共用同一份格式）=====
// 只存「輸入值」：板型、板底、單位、貨物（尺寸／重量／擺位／旋轉）、檢查選項、板型覆蓋值。
// 重量／CBM／利用率都是算出來的，不存 → 載入後用同一套公式重算，避免公式改版後對不上。
// version 2：多了 units（1–4 塊 ULD 的設定）與每件貨物的 unitId；
// 頂層保留 udlCode / plateType / specOverrides / items → 舊版前端與雲端 API 仍讀得到。
export const LOADSIM_SNAPSHOT_VERSION = 2;

// 預設值版本（不是快照格式版本）：2 = 「不可以 up-side-down」預設開啟。
// 舊快照（沒有這個欄位）就算當時存著舊預設 false，讀取時也一律改用新的預設（true），
// 否則使用者明明沒改過設定，重新開頁卻看到「預設沒有勾」，會以為設定沒生效。
export const LOADSIM_DEFAULTS_VERSION = 2;

export function loadsimSnapshot(extra) {
  const active = loadsimActiveUnit();
  const snapshot = {
    app: 'agl-loadsim',
    version: LOADSIM_SNAPSHOT_VERSION,
    savedAt: new Date().toISOString(),
    unit: loadsimState.unit,
    uldCode: active.uldCode,
    plateType: active.plateType,
    specOverrides: JSON.parse(JSON.stringify(active.specOverrides || {})),
    units: loadsimUnitList().map(unit => ({
      id: unit.id,
      uldCode: unit.uldCode,
      plateType: unit.plateType === 'thick' ? 'thick' : 'thin',
      specOverrides: JSON.parse(JSON.stringify(unit.specOverrides || {}))
    })),
    activeUnitId: active.id,
    // 深拷貝：存檔後繼續操作不會污染已存的那一份
    items: JSON.parse(JSON.stringify(loadsimState.items)),
    allowOverhang: loadsimState.allowOverhang,
    requireSupport: loadsimState.requireSupport,
    supportMinPct: loadsimState.supportMinPct,
    supportAreaEnabled: loadsimState.supportAreaEnabled,
    itemMaxKg: loadsimState.itemMaxKg,
    itemMaxEnabled: loadsimState.itemMaxEnabled,
    // 全域「不可以 up-side-down」＋每件貨物的 flag 都存（載入後行為完全一致）
    noUpsideDown: !!loadsimState.noUpsideDown,
    // 預設值版本（舊存檔沒有 → 讀取時套用新的預設值，見 LOADSIM_DEFAULTS_VERSION）
    defaultsVersion: LOADSIM_DEFAULTS_VERSION,
    seq: loadsimState.seq
  };
  return extra && typeof extra === 'object' ? Object.assign(snapshot, extra) : snapshot;
}

// ===== localStorage 存取（單一份「上次的樣子」，開頁自動還原）=====
export function loadsimSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(LOADSIM_STORAGE_KEY, JSON.stringify(loadsimSnapshot()));
    } catch (err) {
      console.warn('[loadsim] 無法暫存狀態:', err);
    }
  }, 500);
}

function sanitizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const l = Number(raw.dims && raw.dims.l);
  const w = Number(raw.dims && raw.dims.w);
  const h = Number(raw.dims && raw.dims.h);
  if (!(l > 0 && w > 0 && h > 0)) return null;
  const count = loadsimOrientCount();
  const orient = ((Math.round(Number(raw.orient) || 0) % count) + count) % count;
  const unitId = Number(raw.unitId);
  return {
    id: Number(raw.id) || 0,
    // 這件貨物屬於哪一塊 ULD（1–4）；舊存檔沒有 unitId → 0，之後由 loadsimFixItemUnits() 補成 1
    unitId: unitId > 0 ? unitId : 0,
    name: String(raw.name || 'Cargo'),
    // MAWB：同一張主提單可以有多種尺寸（明細列會把第一列當 parent、其餘當 child）
    mawb: normalizeMawb(raw.mawb),
    dims: { l, w, h },
    weight: Math.max(0, Number(raw.weight) || 0),
    color: typeof raw.color === 'string' && raw.color ? raw.color : LOADSIM_COLORS[0],
    orient,
    x: Number(raw.x) || 0,
    y: Math.max(0, Number(raw.y) || 0),
    z: Number(raw.z) || 0,
    placed: !!raw.placed,
    // 暫存＝已放到畫面上但不在板內（拖到板外的暫存區）。
    // 暫存區是「所有 ULD 共用」的：貨物在哪一塊板暫存都不影響其他 ULD 看得到它。
    staged: !!raw.placed && !!raw.staged,
    // 這件暫存貨物的 x / z 是以「哪一塊 ULD 的板型」量出來的座標（0 = 沿用 unitId）。
    // 換到別的 ULD 顯示時要依板型大小換算（見 geometry.js 的 loadsimMapStagePosition）。
    stageUnitId: Number(raw.stageUnitId) > 0 ? Number(raw.stageUnitId) : 0,
    // 「不可以 up-side-down」逐件設定（預設 true＝這件不可倒置；沒帶這個欄位的舊資料也當 true）
    noUpsideDown: raw.noUpsideDown !== false
  };
}

function sanitizeUnit(raw, index) {
  const unit = createUnit(index + 1, raw || {});
  return unit;
}

// 確保 units 至少 1 塊、不超過 4 塊，且 activeUnitId 指向存在的 ULD
export function loadsimEnsureUnits() {
  let units = Array.isArray(loadsimState.units) ? loadsimState.units.filter(Boolean) : [];
  if (!units.length) units = [createUnit(1)];
  if (units.length > LOADSIM_ULD_LIMIT) units = units.slice(0, LOADSIM_ULD_LIMIT);
  // id 重新整理成 1..n（連續），貨物的 unitId 由 loadsimFixItemUnits() 對照
  const remap = new Map();
  units = units.map((raw, index) => {
    const unit = sanitizeUnit(raw, index);
    unit.id = index + 1;
    if (raw && isFinite(Number(raw.id))) remap.set(Number(raw.id), unit.id);
    return unit;
  });
  loadsimState.units = units;
  const active = Number(loadsimState.activeUnitId);
  if (!units.some(unit => unit.id === active)) loadsimState.activeUnitId = units[0].id;
  return remap;
}

// 貨物的 unitId 修復：不存在 → 放回第一塊 ULD（不放生成「孤兒貨」而消失）
export function loadsimFixItemUnits() {
  const ids = new Set(loadsimUnitList().map(unit => unit.id));
  const fallback = loadsimUnitList()[0] ? loadsimUnitList()[0].id : 1;
  loadsimState.items.forEach((item) => {
    if (!ids.has(Number(item.unitId))) item.unitId = fallback;
    // 暫存座標的基準 ULD 不見了 → 退回這件貨物的 unitId（顯示時再換算）
    if (item.stageUnitId && !ids.has(Number(item.stageUnitId))) item.stageUnitId = 0;
  });
}

// ===== 多 ULD 操作（1–4 塊）=====
export function loadsimUnitCount() {
  return loadsimUnitList().length;
}

export function loadsimCanAddUnit() {
  return loadsimUnitCount() < LOADSIM_ULD_LIMIT;
}

// 新增一塊 ULD（沿用目前這塊的板型／板底，板型覆寫值不複製），回傳新 ULD
export function loadsimAddUnit(options = {}) {
  if (!loadsimCanAddUnit()) return null;
  const active = loadsimActiveUnit();
  const id = loadsimUnitCount() + 1;
  const unit = createUnit(id, {
    uldCode: options.uldCode || active.uldCode || LOADSIM_ULD_DEFAULT_CODE,
    plateType: options.plateType || active.plateType,
    specOverrides: {}
  });
  loadsimPushHistory();
  loadsimUnitList().push(unit);
  loadsimState.activeUnitId = unit.id;
  loadsimSave();
  loadsimEmit();
  return unit;
}

// 移除一塊 ULD：其上的貨物一併刪除（畫面會先確認）；最後一塊不可移除
export function loadsimRemoveUnit(id) {
  const units = loadsimUnitList();
  if (units.length <= 1) return false;
  const target = Number(id);
  if (!units.some(unit => unit.id === target)) return false;
  loadsimPushHistory();
  loadsimState.units = units.filter(unit => unit.id !== target);
  const removedIndex = units.findIndex(unit => unit.id === target);
  // id 重新連續編號，貨物 unitId 跟著平移
  const remap = new Map();
  loadsimState.units.forEach((unit, index) => {
    const oldId = Number(unit.id);
    remap.set(oldId, index + 1);
    unit.id = index + 1;
  });
  loadsimState.items = loadsimState.items
    // 板上／待裝的貨物跟著那一塊一起刪；「暫存」是共用暫存區的貨物 → 保留
    // （否則把某塊 ULD 移除時，暫存在板外、其他 ULD 還看得到的貨物會一起消失）
    .filter(item => (Number(item.unitId) || 1) !== target || (item.placed && item.staged))
    .map(item => {
      const next = remap.get(Number(item.unitId) || 1);
      if (next) item.unitId = next;
      if (!next && (Number(item.unitId) || 1) === target) {
        // 原本屬於被移除那一塊的暫存貨物 → 改掛到第一塊（貨物本身保留）
        item.unitId = loadsimState.units[0] ? loadsimState.units[0].id : 1;
      }
      const stageNext = remap.get(Number(item.stageUnitId) || 0);
      item.stageUnitId = stageNext || 0;
      return item;
    });
  const active = Number(loadsimState.activeUnitId);
  loadsimState.activeUnitId = loadsimState.units[Math.min(removedIndex, loadsimState.units.length - 1)].id;
  if (loadsimState.activeUnitId === target) loadsimState.activeUnitId = loadsimState.units[0].id;
  if (active !== target && remap.has(active)) loadsimState.activeUnitId = remap.get(active);
  if (loadsimState.selectedId && !loadsimGetItem(loadsimState.selectedId)) loadsimState.selectedId = null;
  loadsimSave();
  loadsimEmit();
  return true;
}

// 切換目前作用中的 ULD
export function loadsimSetActiveUnit(id) {
  const target = Number(id);
  if (!loadsimUnitList().some(unit => unit.id === target)) return false;
  if (Number(loadsimState.activeUnitId) === target) return true;
  loadsimState.activeUnitId = target;
  loadsimState.selectedId = null;
  loadsimSave();
  loadsimEmit();
  return true;
}

// 目前這塊 ULD 的貨物（包含待裝＝unitId 指向這塊但還沒 placed）
// 舊資料／舊存檔沒有 unitId → 一律視為第 1 塊 ULD（向後相容）
export function loadsimActiveItems() {
  const id = Number(loadsimActiveUnit().id);
  return loadsimState.items.filter(item => (Number(item.unitId) || 1) === id);
}

// 目前這塊 ULD 「已上板」（placed 且不是暫存）的貨物
export function loadsimActivePlacedItems() {
  return loadsimActiveItems().filter(item => item.placed && !item.staged);
}

// 把貨物分配到某塊 ULD（預設：目前作用中的那一塊）
export function loadsimAssignItemUnit(id, unitId) {
  const item = loadsimGetItem(id);
  if (!item) return null;
  const target = loadsimUnitById(unitId || loadsimState.activeUnitId);
  if (!target) return null;
  if (Number(item.unitId) === Number(target.id)) return item;
  loadsimPushHistory();
  item.unitId = target.id;
  item.placed = false;
  item.staged = false;
  item.stageUnitId = 0;
  item.x = 0;
  item.y = 0;
  item.z = 0;
  loadsimSave();
  loadsimEmit();
  return item;
}

// 全部尚未上板的貨物（不分 ULD；給「全部 ULD 總覽」用）
export function loadsimAllPendingItems() {
  return loadsimState.items.filter(item => !item.placed);
}

// 套用快照（本機存檔 / 雲端存檔 / 匯入 JSON / 上次暫存都走這裡）
// 回傳是否有還原；壞資料一律略過，不讓整份存檔失敗
export function loadsimApplySnapshot(data) {
  if (!data || typeof data !== 'object') return false;

  if (data.unit === 'in' || data.unit === 'cm') loadsimState.unit = data.unit;

  // ===== 1–4 塊 ULD =====
  // version 2 有 units；version 1（與更舊的存檔）只有頂層 uldCode / plateType / specOverrides
  // → 一律還原成「第 1 塊 ULD」，行為與舊版完全相同。
  if (Array.isArray(data.units) && data.units.length) {
    loadsimState.units = data.units
      .filter(Boolean)
      .slice(0, LOADSIM_ULD_LIMIT)
      .map((unit, index) => sanitizeUnit(unit, index));
  } else {
    const legacy = createUnit(1, {
      uldCode: typeof data.uldCode === 'string' && data.uldCode ? data.uldCode : undefined,
      plateType: data.plateType,
      specOverrides: data.specOverrides && typeof data.specOverrides === 'object' ? data.specOverrides : {}
    });
    loadsimState.units = [legacy];
  }
  const unitRemap = loadsimEnsureUnits();

  const activeIdRaw = Number(data.activeUnitId);
  const activeId = unitRemap.has(activeIdRaw) ? unitRemap.get(activeIdRaw) : activeIdRaw;
  loadsimState.activeUnitId = loadsimUnitList().some(unit => unit.id === activeId)
    ? activeId
    : loadsimUnitList()[0].id;

  if (typeof data.allowOverhang === 'boolean') loadsimState.allowOverhang = data.allowOverhang;
  if (typeof data.requireSupport === 'boolean') loadsimState.requireSupport = data.requireSupport;
  if (isFinite(Number(data.supportMinPct)) && Number(data.supportMinPct) >= 0) {
    loadsimState.supportMinPct = Math.min(100, Math.round(Number(data.supportMinPct)));
  }
  if (typeof data.supportAreaEnabled === 'boolean') loadsimState.supportAreaEnabled = data.supportAreaEnabled;
  if (isFinite(Number(data.itemMaxKg)) && Number(data.itemMaxKg) > 0) loadsimState.itemMaxKg = Number(data.itemMaxKg);
  if (typeof data.itemMaxEnabled === 'boolean') loadsimState.itemMaxEnabled = data.itemMaxEnabled;
  // 「不可以 up-side-down」：預設開啟（2026-12-09 起）。
  // 舊快照（沒有 defaultsVersion 或 < 2）不管存著什麼，一律套用新的預設 true；
  // 新快照就照存檔（使用者自己取消過就保持取消）。
  const defaultsVersion = Number(data.defaultsVersion) || 1;
  const legacyDefaults = defaultsVersion < LOADSIM_DEFAULTS_VERSION;
  loadsimState.noUpsideDown = legacyDefaults ? true : data.noUpsideDown !== false;
  if (isFinite(Number(data.seq)) && Number(data.seq) > 0) loadsimState.seq = Math.floor(Number(data.seq));

  // 逐件 flag：舊版存檔（或沒有這個欄位）→ 一律跟隨全域值；
  // 有這個欄位的存檔就照存檔（允許個別貨物與全域不同）
  const hasPerItemFlag = !legacyDefaults && Array.isArray(data.items) &&
    data.items.some(raw => raw && typeof raw.noUpsideDown === 'boolean');

  if (Array.isArray(data.items)) {
    loadsimState.items = data.items
      .map(sanitizeItem)
      .filter(Boolean)
      .map((item) => {
        // ULD id 可能被重新編號（非連續／超過 4 塊）→ 貨物的 unitId 跟著換
        const next = unitRemap.get(Number(item.unitId));
        if (next) item.unitId = next;
        if (!hasPerItemFlag) item.noUpsideDown = !!loadsimState.noUpsideDown;
        return item;
      });
  }
  loadsimFixItemUnits();

  // id 修復：匯入的檔案可能缺 id 或重複（例：手改 JSON）→ 重新配號，
  // 否則拖曳／刪除／明細列會抓到錯的貨物
  const used = new Set();
  let nextId = 1;
  loadsimState.items.forEach((item) => {
    let id = Number(item.id) || 0;
    if (id <= 0 || used.has(id)) {
      while (used.has(nextId)) nextId += 1;
      id = nextId;
      item.id = id;
    }
    used.add(id);
  });

  const maxId = loadsimState.items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
  loadsimState.seq = Math.max(loadsimState.seq, maxId + 1);
  loadsimState.selectedId = null;
  return true;
}

// 讀取上次狀態（回傳是否有還原）
export function loadsimLoadStored() {
  let raw = null;
  try { raw = localStorage.getItem(LOADSIM_STORAGE_KEY); } catch (e) { raw = null; }
  if (!raw) return false;

  let data;
  try { data = JSON.parse(raw); } catch (e) { return false; }
  return loadsimApplySnapshot(data);
}

// ===== 貨物操作 =====
export function loadsimNextColor() {
  return LOADSIM_COLORS[(loadsimState.seq - 1) % LOADSIM_COLORS.length];
}

// MAWB 正規化（空字串＝沒有 MAWB）：去頭尾空白、最多 20 字
export function normalizeMawb(value) {
  return String(value == null ? '' : value).trim().slice(0, 20);
}

function pushNewItem({ dims, weight, name, color, mawb }) {
  const id = loadsimState.seq++;
  const item = {
    id,
    // 新貨物一律先歸到「目前作用中的 ULD」的待裝清單
    unitId: Number(loadsimActiveUnit().id),
    name: (name && String(name).trim()) || `Ctn#${id}`,
    mawb: normalizeMawb(mawb),
    dims: { l: Number(dims.l), w: Number(dims.w), h: Number(dims.h) },
    weight: Math.max(0, Number(weight) || 0),
    color: color || loadsimNextColor(),
    orient: 0,
    x: 0, y: 0, z: 0,
    placed: false,
    staged: false,
    stageUnitId: 0,
    // 「不可以 up-side-down」：新增貨物先記住當下的全域設定，之後可在明細表逐件改
    noUpsideDown: !!loadsimState.noUpsideDown
  };
  loadsimState.items.push(item);
  return item;
}

// 由輸入表產生貨物（qty 件），回傳新貨物陣列
export function loadsimCreateItems({ dims, weight, qty, name, color, mawb }) {
  const count = Math.max(1, Math.min(200, Math.floor(Number(qty) || 1)));
  const created = [];
  loadsimPushHistory();
  for (let i = 0; i < count; i++) {
    created.push(pushNewItem({ dims, weight, name, color, mawb }));
  }
  loadsimSave();
  loadsimEmit();
  return created;
}

// 一次建立多列尺寸（① 表單的「＋ 新增」）：共用名稱／MAWB，只寫一筆復原紀錄
// rows: [{ dims: {x,y,z in cm}, weight, qty }]
export function loadsimCreateItemsBatch(rows, options = {}) {
  const name = options.name;
  const color = options.color;
  const mawb = options.mawb;
  const created = [];
  loadsimPushHistory();
  (rows || []).forEach(row => {
    if (!row || !row.dims) return;
    const count = Math.max(1, Math.min(200, Math.floor(Number(row.qty) || 1)));
    for (let i = 0; i < count; i++) {
      created.push(pushNewItem({ dims: row.dims, weight: row.weight, name, color, mawb }));
    }
  });
  if (created.length) {
    loadsimSave();
    loadsimEmit();
  }
  return created;
}

// 修改既有貨物（明細列點選 → 表單編輯）：rows 依序對應 ids
// 多出來的列 → 新增貨物（同一 MAWB／名稱）；沒有對應列的舊貨物 → 刪除；只寫一筆復原紀錄
export function loadsimUpdateCargo({ ids, rows, name, mawb }) {
  const targets = (ids || [])
    .map(id => loadsimState.items.find(item => item.id === Number(id)))
    .filter(Boolean);
  if (!targets.length) return null;

  loadsimPushHistory();
  const normalizedMawb = normalizeMawb(mawb);
  const trimmedName = name && String(name).trim() ? String(name).trim() : '';
  const kept = new Set();
  const created = [];
  let updated = 0;

  (rows || []).forEach((row, index) => {
    if (!row || !row.dims) return;
    const item = targets[index];
    if (item) {
      kept.add(item.id);
      item.dims = { l: Number(row.dims.l), w: Number(row.dims.w), h: Number(row.dims.h) };
      item.weight = Math.max(0, Number(row.weight) || 0);
      item.mawb = normalizedMawb;
      if (trimmedName) item.name = trimmedName;
      updated += 1;
      return;
    }
    const count = Math.max(1, Math.min(200, Math.floor(Number(row.qty) || 1)));
    for (let i = 0; i < count; i++) {
      created.push(pushNewItem({ dims: row.dims, weight: row.weight, name: trimmedName, mawb: normalizedMawb }));
    }
  });

  const removedIds = targets.filter(item => !kept.has(item.id)).map(item => item.id);
  if (removedIds.length) {
    const remove = new Set(removedIds);
    loadsimState.items = loadsimState.items.filter(item => !remove.has(item.id));
    if (remove.has(loadsimState.selectedId)) loadsimState.selectedId = null;
  }

  loadsimSave();
  loadsimEmit();
  return { updated, created: created.length, removed: removedIds.length };
}

export function loadsimGetItem(id) {
  return loadsimState.items.find(item => item.id === Number(id)) || null;
}

export function loadsimPlaceItem(id, pos, staged = false) {
  const item = loadsimGetItem(id);
  if (!item) return null;
  loadsimPushHistory();
  // 上板＝一定是在目前作用中的這塊 ULD
  item.unitId = Number(loadsimActiveUnit().id);
  item.placed = true;
  item.staged = !!staged;
  // 暫存的座標以「目前這塊 ULD 的板型」為準
  item.stageUnitId = staged ? Number(loadsimActiveUnit().id) : 0;
  item.x = Number(pos.x) || 0;
  item.y = Math.max(0, Number(pos.y) || 0);
  item.z = Number(pos.z) || 0;
  loadsimState.selectedId = item.id;
  loadsimSave();
  loadsimEmit();
  return item;
}

// 移動已放置的貨物（拖曳結束時呼叫）
// staged = true 表示放到板外的「暫存區」（不算在板上）。
// 暫存區是所有 ULD 共用的 → 放上任何一塊板就歸屬那一塊（unitId 換成目前作用中的 ULD）。
export function loadsimMoveItem(id, pos, staged = false) {
  const item = loadsimGetItem(id);
  if (!item) return null;
  loadsimPushHistory();
  item.placed = true;
  item.staged = !!staged;
  if (item.staged) {
    // 暫存座標以「目前這塊 ULD 的板型」為準（切到別的 ULD 再換算）
    item.stageUnitId = Number(loadsimActiveUnit().id);
  } else {
    item.unitId = Number(loadsimActiveUnit().id);
    item.stageUnitId = 0;
  }
  item.x = Number(pos.x) || 0;
  item.y = Math.max(0, Number(pos.y) || 0);
  item.z = Number(pos.z) || 0;
  loadsimSave();
  loadsimEmit();
  return item;
}

// 從板上移回「待裝」清單
export function loadsimUnplaceItem(id) {
  const item = loadsimGetItem(id);
  if (!item) return;
  loadsimPushHistory();
  item.placed = false;
  item.staged = false;
  item.stageUnitId = 0;
  item.x = 0; item.y = 0; item.z = 0;
  if (loadsimState.selectedId === item.id) loadsimState.selectedId = null;
  loadsimSave();
  loadsimEmit();
}

export function loadsimDeleteItem(id) {
  const idx = loadsimState.items.findIndex(item => item.id === Number(id));
  if (idx === -1) return;
  loadsimPushHistory();
  loadsimState.items.splice(idx, 1);
  if (loadsimState.selectedId === Number(id)) loadsimState.selectedId = null;
  loadsimSave();
  loadsimEmit();
}

// 一次刪除多件（明細列「刪除整個 MAWB」）：只寫一筆復原紀錄，回傳刪除件數
export function loadsimDeleteItems(ids) {
  const targets = new Set((ids || []).map(id => Number(id)));
  if (!targets.size) return 0;
  const before = loadsimState.items.length;
  loadsimPushHistory();
  loadsimState.items = loadsimState.items.filter(item => !targets.has(item.id));
  const removed = before - loadsimState.items.length;
  if (!removed) return 0;
  if (targets.has(loadsimState.selectedId)) loadsimState.selectedId = null;
  loadsimSave();
  loadsimEmit();
  return removed;
}

export function loadsimRotateItem(id, step = 1) {
  const item = loadsimGetItem(id);
  if (!item) return 0;
  loadsimPushHistory();
  // 「不可以 up-side-down」的貨物：只在正放 ⇄ 水平轉 90° 之間轉（見 geometry.loadsimNextOrient）
  if (item.noUpsideDown) item.orient = loadsimNextOrient(item, true);
  else item.orient = (item.orient + step + loadsimOrientCount()) % loadsimOrientCount();
  loadsimSave();
  loadsimEmit();
  return item.orient;
}

// ===== 「不可以 up-side-down」=====
// 全域開關：勾選＝所有貨物只能貼平旋轉（逐件 flag 一起設定）；取消＝回到舊行為（6 方向）
// 回傳「目前仍是側倒／前倒」的貨物 id（呼叫端負責把它們轉回正放，因為那需要板型與重疊判定）
// options.silent = true → 不立即存檔／重畫（呼叫端自己收尾，避免中間狀態閃一下）
export function loadsimSetNoUpsideDown(value, options = {}) {
  const next = !!value;
  loadsimState.noUpsideDown = next;
  loadsimState.items.forEach((item) => { item.noUpsideDown = next; });
  if (!options.silent) {
    loadsimSave();
    loadsimEmit();
  }
  if (!next) return [];
  return loadsimState.items
    .filter(item => !loadsimIsFlatOrient(item.orient))
    .map(item => Number(item.id));
}

// 逐件設定（明細表的 checkbox）；回傳這件是否還需要「轉回正放」
export function loadsimSetItemNoUpsideDown(id, value, options = {}) {
  const item = loadsimGetItem(id);
  if (!item) return null;
  item.noUpsideDown = !!value;
  if (!options.silent) {
    loadsimSave();
    loadsimEmit();
  }
  return { item, needsSnap: !!value && !loadsimIsFlatOrient(item.orient) };
}

// 把一件貨物轉回正放（貼平、原高度軸向上）；pos 可一併改位置（自動找位時用）
// 只改資料，存檔／重畫由呼叫端負責（要與尋找位置綁在同一次操作）
export function loadsimSnapItemUpright(id, pos) {
  const item = loadsimGetItem(id);
  if (!item) return null;
  item.orient = 0;
  if (pos) {
    if (isFinite(Number(pos.x))) item.x = Number(pos.x);
    if (isFinite(Number(pos.y))) item.y = Math.max(0, Number(pos.y));
    if (isFinite(Number(pos.z))) item.z = Number(pos.z);
  }
  return item;
}

export function loadsimSelect(id) {
  loadsimState.selectedId = id ? Number(id) : null;
  loadsimEmit();
}

export function loadsimClearAll() {
  loadsimPushHistory();
  const activeId = Number(loadsimActiveUnit().id);
  // 只清「目前這塊 ULD」的貨物；其他 ULD 不動
  loadsimState.items = loadsimState.items.filter(item => (Number(item.unitId) || 1) !== activeId);
  loadsimState.selectedId = null;
  loadsimSave();
  loadsimEmit();
}

// 已裝 / 暫存 / 未裝分開（畫布只畫目前這塊 ULD 已放到板上的，含暫存區）
export function loadsimPlacedItems() {
  return loadsimActiveItems().filter(item => item.placed);
}

export function loadsimBoardItems() {
  return loadsimActiveItems().filter(item => item.placed && !item.staged);
}

// 暫存區是所有 ULD 共用的 → 「暫存貨物」不分 ULD，全部回傳
export function loadsimStagedItems() {
  return loadsimStagedItemsAll();
}

// 全部暫存貨物（任何一塊 ULD 的暫存區都算同一區）
export function loadsimStagedItemsAll() {
  return loadsimState.items.filter(item => item.placed && item.staged);
}

export function loadsimPendingItems() {
  return loadsimActiveItems().filter(item => !item.placed);
}

// 貨物目前方向的尺寸（給清單/tooltip 顯示）
export function loadsimItemDims(item) {
  return loadsimDimsOf(item);
}

