// ===== HKIA CDP：SIT 查詢 =====
// 預報關在 SIT 的查詢鍵是送出時的 documentId（#402 的 ra_reference_id）。
// 出口訂單的查詢鍵是 HAWB（#406 的 export_order_reference_num）。
// MAWB 沒有清單 API：先對本機 SIT 歷史找出 documentId／HAWB，再向 SIT 讀回目前內容。
import { hkiaApi } from './api.js';
import { esc, badge, jsonHtml } from './ui.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createSitState() {
  return {
    q: '',
    rows: [],
    results: [],
    note: '',
    loading: false,
    indexReady: false,
    indexError: ''
  };
}

export function digits(value) {
  return String(value === undefined || value === null ? '' : value).replace(/\D/g, '');
}

export function formatMawb(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  const d = digits(raw);
  if (d.length !== 11) return raw;
  return `${d.slice(0, 3)}-${d.slice(3)}`;
}

export function isUuid(value) {
  return UUID_RE.test(String(value || '').trim());
}

function shipmentOf(body) {
  if (!body || typeof body !== 'object') return null;
  return body.lo && body.lo.shipment ? body.lo.shipment : null;
}

function waybillOf(ship) {
  const wb = ship && ship.waybillNumber;
  if (!wb) return '';
  if (typeof wb === 'string') return wb;
  return wb.waybillNumber || '';
}

function documentIdOf(ship) {
  const ext = ship && Array.isArray(ship.externalReference) ? ship.externalReference[0] : null;
  return (ext && ext.documentId) || '';
}

function pieceOf(ship) {
  return ship && Array.isArray(ship.containedPiece) ? ship.containedPiece[0] : null;
}

function flightText(ship) {
  const booking = ship && ship.waybillNumber && ship.waybillNumber.booking;
  const move = booking && booking.transportMovement;
  const id = (move && move.transportIdentifier) || '';
  const date = (move && move.departureDate) || '';
  return [id, date].filter(Boolean).join(' · ');
}

function weightOf(piece) {
  if (!piece) return { label: '', value: '' };
  if (piece.grossWeight && piece.grossWeight.value !== undefined && piece.grossWeight.value !== null && piece.grossWeight.value !== '') {
    return { label: '毛重', value: `${piece.grossWeight.value} kg` };
  }
  if (piece.netWeight && piece.netWeight.value !== undefined && piece.netWeight.value !== null && piece.netWeight.value !== '') {
    return { label: '淨重', value: `${piece.netWeight.value} kg` };
  }
  return { label: '', value: '' };
}

function qtyOf(ship, piece) {
  if (ship && ship.totalPieceCount !== undefined && ship.totalPieceCount !== null && ship.totalPieceCount !== '') {
    return ship.totalPieceCount;
  }
  const qty = piece && piece.containedItems && piece.containedItems[0] && piece.containedItems[0].quantity;
  return qty ? qty.value : '';
}

function blankRow(kind, id) {
  return {
    kind,
    id,
    mawb: '',
    cto: '',
    dest: '',
    flight: '',
    pieces: '',
    weight: '',
    goods: '',
    status: '',
    lastSeen: ''
  };
}

function fillFromShipment(row, ship, preferMawb) {
  if (!ship) return;
  const wb = waybillOf(ship);
  const doc = documentIdOf(ship);
  if (preferMawb) {
    if (wb) row.mawb = formatMawb(wb);
  } else if (doc && digits(doc).length === 11) {
    row.mawb = formatMawb(doc);
  }
  const cto = ship.cto && ship.cto.companyName;
  const dest = ship.deliveryLocation && ship.deliveryLocation.code;
  const flight = flightText(ship);
  const piece = pieceOf(ship);
  const pieces = qtyOf(ship, piece);
  const weight = weightOf(piece);
  if (cto) row.cto = cto;
  if (dest) row.dest = dest;
  if (flight) row.flight = flight;
  if (pieces !== '' && pieces !== undefined && pieces !== null) row.pieces = pieces;
  if (weight.value) row.weight = weight.value;
  if (piece && piece.goodsDescription) row.goods = piece.goodsDescription;
}

function seen(row, item) {
  if (item && item.ts) row.lastSeen = item.ts;
}

function requestShipment(item) {
  return shipmentOf(item && item.request && item.request.body);
}

function responseShipment(item) {
  return shipmentOf(item && item.response);
}

export function indexSitHistory(items) {
  const list = (Array.isArray(items) ? items : [])
    .filter((item) => item && item.env === 'sit')
    .slice()
    .sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  const map = new Map();

  list.forEach((item) => {
    const api = item.api;
    if (api === '#401' || api === '#415' || api === '#403' || api === '#404') {
      const req = requestShipment(item);
      const res = responseShipment(item);
      const id = documentIdOf(req) || documentIdOf(res)
        || (item.request && item.request.params && item.request.params.ra_reference_id)
        || '';
      if (!id) return;
      const row = map.get(`pre:${id}`) || blankRow('predeclaration', id);
      fillFromShipment(row, req, true);
      fillFromShipment(row, res, true);
      if (api === '#404' && item.ok) row.status = 'DELETED';
      else if (item.ok && !row.status) row.status = '已送出';
      else if (!item.ok && api !== '#404' && row.status !== 'SAVED' && row.status !== 'DELETED') row.status = '送出失敗';
      seen(row, item);
      map.set(`pre:${id}`, row);
      return;
    }
    if (api === '#402') {
      const res = responseShipment(item);
      const id = documentIdOf(res)
        || (item.request && item.request.params && item.request.params.ra_reference_id)
        || '';
      if (!id || !item.ok) return;
      const row = map.get(`pre:${id}`) || blankRow('predeclaration', id);
      fillFromShipment(row, res, true);
      const status = item.response && item.response.predeclaration && item.response.predeclaration.status;
      if (status) row.status = status;
      seen(row, item);
      map.set(`pre:${id}`, row);
      return;
    }
    if (api === '#405' || api === '#407' || api === '#408' || api === '#406') {
      const req = requestShipment(item);
      const res = responseShipment(item);
      const id = waybillOf(req) || waybillOf(res)
        || (item.response && item.response.export_order_reference_num)
        || (item.request && item.request.params && item.request.params.export_order_reference_num)
        || '';
      if (!id) return;
      const row = map.get(`exo:${id}`) || blankRow('export-order', id);
      fillFromShipment(row, req, false);
      fillFromShipment(row, res, false);
      if (api === '#408' && item.ok) row.status = 'DELETED';
      else if (item.ok && (api === '#405' || api === '#407') && !row.status) row.status = '已建立';
      else if (!item.ok && api !== '#406' && api !== '#408' && row.status !== 'DELETED') row.status = '送出失敗';
      seen(row, item);
      map.set(`exo:${id}`, row);
    }
  });

  return Array.from(map.values()).sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
}

function callForRow(row) {
  if (row.kind === 'export-order') {
    return { api: '#406', title: '出口訂單', params: { export_order_reference_num: row.id } };
  }
  return { api: '#402', title: '預報關', params: { ra_reference_id: row.id } };
}

function pushCall(calls, seenKeys, call) {
  const key = `${call.api}:${JSON.stringify(call.params)}`;
  if (seenKeys.has(key)) return;
  seenKeys.add(key);
  calls.push(call);
}

export function planQueries(raw, rows) {
  const q = String(raw || '').trim();
  const calls = [];
  const seenKeys = new Set();
  let note = '';
  if (!q) return { calls, note };
  const list = Array.isArray(rows) ? rows : [];

  if (isUuid(q)) {
    pushCall(calls, seenKeys, { api: '#402', title: '預報關', params: { ra_reference_id: q } });
    return { calls, note: '用 documentId 向 SIT 查預報關（#402）。' };
  }
  if (/^cto/i.test(q)) {
    pushCall(calls, seenKeys, { api: '#402', title: '預報關', params: { cto_predeclaration_num: q } });
    return { calls, note: '用貨站單號向 SIT 查預報關（#402）。' };
  }

  const qDigits = digits(q);
  if (qDigits.length === 11) {
    const matched = list.filter((row) => digits(row.mawb) === qDigits || digits(row.id) === qDigits);
    matched.forEach((row) => pushCall(calls, seenKeys, callForRow(row)));
    const hyphen = `${qDigits.slice(0, 3)}-${qDigits.slice(3)}`;
    pushCall(calls, seenKeys, { api: '#412', title: '航班離港', params: { waybill_num: hyphen } });
    const preHits = matched.filter((row) => row.kind === 'predeclaration').length;
    note = preHits
      ? `這張 MAWB 在本機有 ${preHits} 筆預報關，會向 SIT 讀回目前內容，並一併查航班離港。`
      : '本機沒有這張 MAWB 的預報關 documentId，只向 SIT 查航班離港（#412）。預報關要有建立時的 documentId 才查得到。';
    return { calls: calls.slice(0, 8), note };
  }

  const lowered = q.toLowerCase();
  list.filter((row) => String(row.id).toLowerCase() === lowered || String(row.mawb).toLowerCase() === lowered)
    .forEach((row) => pushCall(calls, seenKeys, callForRow(row)));
  pushCall(calls, seenKeys, { api: '#406', title: '出口訂單', params: { export_order_reference_num: q } });
  return { calls: calls.slice(0, 8), note: '向 SIT 查出口訂單（#406）。' };
}

export function filterRows(rows, raw) {
  const q = String(raw || '').trim().toLowerCase();
  const list = Array.isArray(rows) ? rows : [];
  if (!q) return list;
  const d = digits(q);
  return list.filter((row) => {
    const blob = [row.mawb, row.id, row.cto, row.dest, row.flight, row.goods, row.status, row.kind].join(' ').toLowerCase();
    if (blob.indexOf(q) !== -1) return true;
    return d.length >= 3 && digits(row.mawb).indexOf(d) !== -1;
  });
}

function failText(result) {
  const resp = result && result.response;
  if (resp && typeof resp === 'object') {
    if (resp.message) return String(resp.message);
    if (resp.error) return String(resp.error);
  }
  const err = result && result.error;
  if (err && (err.message || err.code)) return String(err.message || err.code);
  return '查詢失敗';
}

function addField(fields, label, value) {
  if (value === undefined || value === null) return;
  const text = String(value).trim();
  if (!text) return;
  fields.push({ label, value: text });
}

export function summarizeLookup(plan, result) {
  const resp = result && result.response && typeof result.response === 'object' && !Array.isArray(result.response)
    ? result.response
    : null;
  const ship = shipmentOf(resp);
  const piece = pieceOf(ship);
  const pre = resp && resp.predeclaration;
  const ok = !!(result && result.ok);
  const statusText = ok
    ? String((pre && pre.status) || (resp && resp.status) || 'OK')
    : failText(result);
  const fields = [];
  if (!ok) {
    const params = (plan && plan.params) || {};
    const key = Object.keys(params)[0];
    addField(fields, '查詢條件', key ? params[key] : '');
    addField(fields, '說明', statusText);
  }
  if (ship) {
    addField(fields, 'MAWB', formatMawb(waybillOf(ship)));
    addField(fields, 'documentId', documentIdOf(ship));
    addField(fields, '貨站', ship.cto && ship.cto.companyName);
    addField(fields, '目的地', ship.deliveryLocation && ship.deliveryLocation.code);
    addField(fields, '航班', flightText(ship));
    addField(fields, '件數', qtyOf(ship, piece));
    addField(fields, '貨名', piece && piece.goodsDescription);
    const weight = weightOf(piece);
    addField(fields, weight.label, weight.value);
    addField(fields, '交貨時間', ship.deliveryToCtoDateTime);
    const segment = piece && Array.isArray(piece.transportSegment) ? piece.transportSegment[0] : null;
    const vehicle = segment && segment.transportMeans && segment.transportMeans.vehicleRegistration;
    addField(fields, '車輛', vehicle);
    addField(fields, 'RA', piece && piece.raCode);
    addField(fields, 'RF', piece && piece.rfCode);
  }
  if (resp && resp.export_order_reference_num) addField(fields, '出口訂單號', resp.export_order_reference_num);
  return {
    title: `${(plan && plan.title) || '查詢'} ${(plan && plan.api) || ''}`.trim(),
    ok,
    http: result && result.status !== undefined ? result.status : '',
    statusText,
    fields,
    response: resp
  };
}

export function statusKind(status) {
  const raw = String(status || '');
  const s = raw.toUpperCase();
  if (/失敗|DELETE|FAIL|REJECT|NOT_FOUND|NOT FOUND/.test(raw) || /DELETE|FAIL|REJECT|NOT_FOUND/.test(s)) return 'error';
  if (s === 'SAVED' || s === 'ACCEPTED' || s === 'ACCEPTED_FROM_CTO' || s === 'OK' || raw === '已送出' || raw === '已建立') return 'ok';
  return 'info';
}

export function hkTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const pick = (type) => {
    const hit = parts.find((part) => part.type === type);
    return hit ? hit.value : '';
  };
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
}

function kindLabel(kind) {
  return kind === 'export-order' ? '出口訂單' : '預報關';
}

function resultsHtml(results) {
  if (!results || !results.length) return '';
  return `<div class="hkia-sit-cards">${results.map((item) => {
    const card = summarizeLookup(item.plan, item.result);
    const facts = card.fields.map((field) => `<div><dt>${esc(field.label)}</dt><dd>${esc(field.value)}</dd></div>`).join('');
    return `<article class="hkia-sit-card ${card.ok ? 'is-ok' : 'is-error'}">
      <header class="hkia-sit-card-head">
        <strong>${esc(card.title)}</strong>
        ${badge(card.statusText, statusKind(card.statusText))}
        ${card.http !== '' && card.http !== undefined ? badge(`HTTP ${card.http}`, card.ok ? 'ok' : 'error') : ''}
      </header>
      ${facts ? `<dl class="hkia-sit-facts">${facts}</dl>` : ''}
      <details class="hkia-json"><summary>SIT 原始 JSON</summary><pre>${jsonHtml(card.response)}</pre></details>
    </article>`;
  }).join('')}</div>`;
}

function listHtml(state) {
  if (!state.indexReady) return '<p class="hkia-muted">正在讀取本機的 SIT 紀錄…</p>';
  if (state.indexError) return `<p class="hkia-muted">讀不到本機紀錄：${esc(state.indexError)}。仍可以直接輸入 documentId 向 SIT 查。</p>`;
  const shown = filterRows(state.rows, state.q);
  if (!state.rows.length) {
    return '<p class="hkia-muted">還沒有送過 SIT 的預報關或出口訂單。可以直接輸入 documentId 或出口訂單號查詢。</p>';
  }
  if (!shown.length) return `<p class="hkia-muted">沒有符合「${esc(state.q)}」的本機紀錄。按「查詢 SIT」仍會向 SIT 查這組條件。</p>`;
  const body = shown.map((row) => `<tr class="${row.status === 'DELETED' ? 'is-deleted' : ''}">
      <td>${esc(hkTime(row.lastSeen))}</td>
      <td>${esc(kindLabel(row.kind))}</td>
      <td class="hkia-mono">${esc(row.mawb || '—')}</td>
      <td class="hkia-mono" title="${esc(row.id)}">${esc(row.id)}</td>
      <td>${esc([row.cto, row.dest].filter(Boolean).join(' → ') || '—')}</td>
      <td>${esc(row.flight || '—')}</td>
      <td>${esc(row.pieces === '' || row.pieces === undefined ? '—' : row.pieces)}</td>
      <td>${esc(row.goods || '—')}</td>
      <td>${badge(row.status || '—', statusKind(row.status))}</td>
      <td><button type="button" class="hkia-mini" data-action="sit-open" data-sit-kind="${esc(row.kind)}" data-sit-id="${esc(row.id)}">向 SIT 查</button></td>
    </tr>`).join('');
  return `<p class="hkia-muted">本機看過 ${state.rows.length} 筆，目前顯示 ${shown.length} 筆。點「向 SIT 查」會讀回 SIT 上的最新內容。</p>
    <div class="hkia-sit-table-wrap"><table class="hkia-table">
      <thead><tr><th>時間（香港）</th><th>種類</th><th>MAWB</th><th>查詢鍵</th><th>貨站</th><th>航班</th><th>件數</th><th>貨名</th><th>狀態</th><th></th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

export function renderSit(state) {
  const data = state || createSitState();
  return `<div class="hkia-sit" data-scope="sit">
    <div class="hkia-flow-head">
      <div>
        <h3>SIT 查詢</h3>
        <p class="hkia-muted">向 https://api-external.sit.hkiacargo.com 讀回目前資料。預報關用建立時的 documentId（#402）；出口訂單用 HAWB（#406）。輸入 MAWB 時，會先從本機紀錄找出對應的 documentId。</p>
      </div>
      ${badge('固定查 SIT', 'info')}
    </div>
    <form class="hkia-sit-search" data-sit-form>
      <label class="hkia-sit-search-label">
        <span>MAWB、documentId 或出口訂單號</span>
        <input type="search" data-sit-q value="${esc(data.q)}" placeholder="例如 160-93953672、documentId 或 H93917" autocomplete="off">
      </label>
      <button type="submit" class="pill btn-primary" data-action="sit-search" ${data.loading ? 'disabled' : ''}>${data.loading ? '查詢中…' : '查詢 SIT'}</button>
    </form>
    ${data.note ? `<p class="hkia-muted" data-sit-note>${esc(data.note)}</p>` : '<p class="hkia-muted" data-sit-note></p>'}
    <div data-sit-results>${resultsHtml(data.results)}</div>
    <div data-sit-list>${listHtml(data)}</div>
  </div>`;
}

async function loadIndex(state, scope) {
  try {
    const data = await hkiaApi.history(300);
    state.rows = indexSitHistory(data.items || []);
    state.indexError = '';
  } catch (err) {
    state.indexError = err && err.message ? err.message : '讀取失敗';
  }
  state.indexReady = true;
  const list = scope.querySelector('[data-sit-list]');
  if (list && scope.isConnected) list.innerHTML = listHtml(state);
}

function startIndex(state, scope) {
  if (state.indexPromise) return state.indexPromise;
  state.indexPromise = loadIndex(state, scope).finally(() => { state.indexPromise = null; });
  return state.indexPromise;
}

async function runCalls(state, scope, calls, note, ctx) {
  state.note = note || '';
  state.loading = true;
  state.results = [];
  const noteEl = scope.querySelector('[data-sit-note]');
  const slot = scope.querySelector('[data-sit-results]');
  const button = scope.querySelector('[data-action="sit-search"]');
  if (noteEl) noteEl.textContent = state.note;
  if (button) { button.disabled = true; button.textContent = '查詢中…'; }
  if (slot) slot.innerHTML = '<p class="hkia-muted">正在向 SIT 查詢…</p>';
  const results = [];
  for (let i = 0; i < calls.length; i += 1) {
    const plan = calls[i];
    let result;
    try {
      result = await hkiaApi.proxy({ env: 'sit', api: plan.api, params: plan.params });
    } catch (err) {
      result = {
        ok: false,
        api: plan.api,
        status: err && err.status ? err.status : 0,
        error: { message: err && err.message ? err.message : '呼叫失敗' }
      };
    }
    results.push({ plan, result });
    state.results = results.slice();
    if (slot && scope.isConnected) slot.innerHTML = resultsHtml(state.results);
  }
  state.loading = false;
  if (button && scope.isConnected) { button.disabled = false; button.textContent = '查詢 SIT'; }
  const okCount = results.filter((item) => item.result && item.result.ok).length;
  if (ctx && ctx.toast) ctx.toast(okCount ? `SIT 回了 ${okCount} 筆` : 'SIT 沒有回傳可讀的資料', !!okCount);
  await loadIndex(state, scope);
}

export function mountSit(root, ctx) {
  const scope = root.querySelector('[data-scope="sit"]');
  if (!scope) return;
  const state = ctx.state.sit;

  if (!state.indexReady) startIndex(state, scope);

  scope.addEventListener('input', (event) => {
    const target = event.target;
    if (!target || !target.matches || !target.matches('[data-sit-q]')) return;
    state.q = target.value;
    const list = scope.querySelector('[data-sit-list]');
    if (list) list.innerHTML = listHtml(state);
  });

  function beginSearch() {
    const input = scope.querySelector('[data-sit-q]');
    state.q = input ? input.value : state.q;
    const go = () => {
      const planned = planQueries(state.q, state.rows);
      if (!planned.calls.length) { ctx.toast('請輸入 MAWB、documentId 或出口訂單號', false); return; }
      runCalls(state, scope, planned.calls, planned.note, ctx);
    };
    if (state.indexReady) go();
    else startIndex(state, scope).then(go);
  }

  scope.addEventListener('submit', (event) => {
    const form = event.target && event.target.closest ? event.target.closest('[data-sit-form]') : null;
    if (!form || !scope.contains(form)) return;
    event.preventDefault();
    beginSearch();
  });

  scope.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="sit-open"]');
    if (!button) return;
    const kind = button.getAttribute('data-sit-kind');
    const id = button.getAttribute('data-sit-id');
    if (!id) return;
    const row = { kind, id };
    const call = callForRow(row);
    state.q = id;
    const input = scope.querySelector('[data-sit-q]');
    if (input) input.value = id;
    const list = scope.querySelector('[data-sit-list]');
    if (list) list.innerHTML = listHtml(state);
    runCalls(state, scope, [call], `${kindLabel(kind)} ${id}`, ctx);
  });
}
