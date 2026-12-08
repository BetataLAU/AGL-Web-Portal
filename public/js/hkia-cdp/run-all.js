// 一次跑完 HKIA CDP 的 15 支 API。順序跟真實流程一樣：
// 先建 Export Order，再依規格 p99–100 上傳安檢圖（screeningMachine 28947），然後預報關。
// 前面失敗不會跳過後面，缺單號的後續呼叫仍會送出並標成 FAIL。
import { esc, badge, resultHtml } from './ui.js';
import { getPreset, buildPreDeclarationPayload, buildScreeningImagePayload, sampleScreeningImage } from './presets.js';

export const RUN_ALL_STEPS = [
  { api: '#001', name: 'Authentication' },
  { api: '#405', name: 'Create Export Order' },
  { api: '#406', name: 'Retrieve Export Order' },
  { api: '#407', name: 'Update Export Order' },
  { api: '#409', name: 'Upload Screening Image' },
  { api: '#401', name: 'Create Pre-Declaration' },
  { api: '#415', name: 'Create Lite Pre-Declaration' },
  { api: '#410', name: 'Retrieve Truck Arrival' },
  { api: '#411', name: 'Retrieve RCL' },
  { api: '#412', name: 'Retrieve Flight Departure' },
  { api: '#403', name: 'Update Pre-Declaration' },
  { api: '#402', name: 'Retrieve Pre-Declaration' },
  { api: '#404', name: 'Delete Pre-Declaration' },
  { api: '#408', name: 'Delete Export Order' },
  { api: '#416', name: 'Delete MAWB' }
];

// 規格：CPSL + CX + BUK 的 #403 必填 raCode（string 7）與 rfCode（string 6）。
// 帳上的 RA020371 有 8 字，SIT 回 param_invalid_format；規格範例 RA00001 可送。
const PIECE_RA_CODE = 'RA00001';
const PIECE_RF_CODE = 'RF0002';

function failMessage(result) {
  if (!result) return '沒有回應';
  const err = result.error || {};
  const body = result.response;
  const fromBody = body && typeof body === 'object' ? (body.message || body.error) : '';
  return err.message || err.code || fromBody || (result.status ? `HTTP ${result.status}` : '失敗');
}

function passMessage(result) {
  const body = result && result.response;
  if (!body || typeof body !== 'object') return 'OK';
  const pre = body.predeclaration;
  if (pre && pre.status) return String(pre.status);
  if (body.encodedPdf) return 'PDF';
  if (Array.isArray(body.rcl)) return body.rcl.length ? `RCL ${body.rcl.length}` : '尚無 RCL';
  if (Array.isArray(body.truck_arrival)) return body.truck_arrival.length ? `到貨 ${body.truck_arrival.length}` : '尚無到貨';
  if (Array.isArray(body.flight_departure_information)) return body.flight_departure_information.length ? `離港 ${body.flight_departure_information.length}` : '尚無離港';
  return body.message || body.status || body.tokenPreview || 'OK';
}

function submittedDocumentId(result) {
  const body = result && result.request && result.request.body;
  const shipment = body && body.lo && body.lo.shipment;
  const ext = shipment && shipment.externalReference && shipment.externalReference[0];
  return (ext && ext.documentId) || '';
}

function notFoundYet(result) {
  const body = result && result.response;
  const code = (body && typeof body === 'object' && body.error)
    || (result && result.error && result.error.code)
    || '';
  return String(code) === 'predeclaration.not_found';
}

function readGoods(result) {
  const body = result && result.response;
  const piece = body && body.lo && body.lo.shipment && body.lo.shipment.containedPiece;
  return (piece && piece[0] && piece[0].goodsDescription) || '';
}

// #415 回 202 後約 0.7 秒仍 not_found，約 1.3 秒才查得到。先等單出現再更新／刪除。
async function waitUntilReadable(id, proxy) {
  const gaps = [900, 800, 1200, 1500];
  let last = null;
  for (let i = 0; i < gaps.length; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, gaps[i]));
    try {
      last = await proxy({ api: '#402', params: { ra_reference_id: id } });
    } catch (err) {
      last = {
        ok: false,
        status: err && err.status ? err.status : 0,
        error: { message: err && err.message ? err.message : '呼叫失敗' }
      };
    }
    if (last && last.ok) return last;
    if (!notFoundYet(last)) return last;
  }
  return last;
}

async function retrieveUpdated(id, proxy) {
  const gaps = [0, 1000, 1500, 2000, 2500, 3000];
  let last = null;
  for (let i = 0; i < gaps.length; i += 1) {
    if (gaps[i]) await new Promise((resolve) => setTimeout(resolve, gaps[i]));
    try {
      last = await proxy({ api: '#402', params: { ra_reference_id: id } });
    } catch (err) {
      last = {
        ok: false,
        status: err && err.status ? err.status : 0,
        error: { message: err && err.message ? err.message : '呼叫失敗' }
      };
    }
    if (readGoods(last) === 'BB') return last;
    if (last && !last.ok && !notFoundYet(last)) return last;
  }
  return last;
}

// #403 用 #415 送出的同一份內容。補上 SIT 要求的 raCode／rfCode，並改貨名與件數，讓後面的 #402 看得出有更新。
function updateBodyFromLite(liteBody) {
  const body = liteBody && typeof liteBody === 'object' ? JSON.parse(JSON.stringify(liteBody)) : {};
  const shipment = body.lo && body.lo.shipment;
  const piece = shipment && Array.isArray(shipment.containedPiece) ? shipment.containedPiece[0] : null;
  if (!shipment || !piece) return body;
  piece.raCode = PIECE_RA_CODE;
  piece.rfCode = PIECE_RF_CODE;
  piece.goodsDescription = 'BB';
  shipment.totalPieceCount = 12;
  const qty = piece.containedItems && piece.containedItems[0] && piece.containedItems[0].quantity;
  if (qty) qty.value = 12;
  return body;
}

function shrink(value, depth) {
  if (value == null || depth > 6) return value;
  if (typeof value === 'string') return value.length > 800 ? `[omitted: ${value.length} chars]` : value;
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => shrink(item, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  Object.keys(value).forEach((key) => {
    const val = value[key];
    if (typeof val === 'string' && val.length > 180 && /base64|signature|encodedPdf|image/i.test(key)) {
      out[key] = `[omitted: ${val.length} chars]`;
    } else {
      out[key] = shrink(val, depth + 1);
    }
  });
  return out;
}

function detailOf(api, name, result, ms) {
  const authBody = result && result.tokenPreview ? {
    tokenPreview: result.tokenPreview,
    expiresAt: result.expiresAt,
    cached: !!result.cached,
    mtls: result.mtls,
    env: result.env
  } : null;
  return {
    ok: !!(result && result.ok),
    status: result && result.status !== undefined ? result.status : 0,
    api,
    name,
    durationMs: ms,
    env: result && result.env,
    url: result && result.url,
    requestId: result && result.requestId,
    request: shrink(result && result.request, 0),
    response: shrink((result && result.response) || authBody, 0),
    error: result && result.error ? result.error : null,
    errors: result && result.errors ? result.errors : [],
    callback: result && result.callback ? result.callback : null,
    signature: result && result.signature ? { algorithm: result.signature.algorithm, hash: result.signature.hash } : null
  };
}

export async function runAllApis({ authTest, proxy, onStep }) {
  const exportOrder = getPreset('bulk_aat').build();
  const lite = getPreset('lite_aat_cto').build();
  const image = sampleScreeningImage();
  let exportRef = '';
  let raRef = '';
  const items = [];

  async function step(api, name, exec) {
    const started = Date.now();
    let result;
    try {
      result = await exec();
    } catch (err) {
      result = {
        ok: false,
        status: err && err.status ? err.status : 0,
        error: { message: err && err.message ? err.message : '呼叫失敗' }
      };
    }
    const ok = !!(result && result.ok);
    const ms = Date.now() - started;
    const row = {
      api,
      name,
      ok,
      status: result && result.status !== undefined ? result.status : 0,
      ms,
      message: String(ok ? passMessage(result) : failMessage(result)).slice(0, 220),
      detail: detailOf(api, name, result, ms)
    };
    items.push(row);
    if (onStep) onStep(items.slice());
    return result || {};
  }

  await step('#001', 'Authentication', () => authTest({ force: true }));

  const created = await step('#405', 'Create Export Order', () => proxy({ api: '#405', body: exportOrder }));
  exportRef = (created.response && created.response.export_order_reference_num) || '';

  await step('#406', 'Retrieve Export Order', () => proxy({
    api: '#406',
    params: { export_order_reference_num: exportRef }
  }));
  await step('#407', 'Update Export Order', () => proxy({
    api: '#407',
    params: { export_order_reference_num: exportRef },
    body: exportOrder
  }));
  await step('#409', 'Upload Screening Image', () => proxy({
    api: '#409',
    params: { export_order_reference_num: exportRef, role: 'ra' },
    body: buildScreeningImagePayload(exportOrder, image, { exportOrderReferenceNum: exportRef })
  }));

  const pre = await step('#401', 'Create Pre-Declaration', () => proxy({
    api: '#401',
    body: buildPreDeclarationPayload(exportOrder, { exportOrderReferenceNum: exportRef })
  }));
  raRef = (pre.response && pre.response.ra_reference_id) || '';

  const liteResult = await step('#415', 'Create Lite Pre-Declaration', () => proxy({ api: '#415', body: lite }));
  // #401 在 SIT 常回 system_error、平台不存單。先等 #415 可查，再用還在的那筆單號。
  // #410／#411／#412 優先用 #401 的 ra_reference_id，沒有就用 #415 的 documentId。
  const liteId = (liteResult && liteResult.ok && submittedDocumentId(liteResult)) || '';
  const liteBody = liteResult && liteResult.request && liteResult.request.body;
  if (liteId) await waitUntilReadable(liteId, proxy);
  const queryRef = raRef || liteId;
  const byQuery = (api) => proxy({ api, params: { ra_reference_id: queryRef } });
  await step('#410', 'Retrieve Truck Arrival', () => byQuery('#410'));
  await step('#411', 'Retrieve RCL', () => byQuery('#411'));
  await step('#412', 'Retrieve Flight Departure', () => byQuery('#412'));
  const byLite = (api, extra) => proxy(Object.assign({ api, params: { ra_reference_id: liteId } }, extra));
  await step('#403', 'Update Pre-Declaration', () => byLite('#403', { body: updateBodyFromLite(liteBody) }));
  // #403 回 202 後內容不會立刻變。#402 重查到貨名已是 BB，或最多約 10 秒。
  await step('#402', 'Retrieve Pre-Declaration', () => retrieveUpdated(liteId, proxy));
  await step('#404', 'Delete Pre-Declaration', () => byLite('#404'));
  await step('#408', 'Delete Export Order', () => proxy({
    api: '#408',
    params: { export_order_reference_num: exportRef }
  }));
  await step('#416', 'Delete MAWB', () => proxy({
    api: '#416',
    params: { mawb_num: exportOrder.mawbNumber || '' }
  }));

  return items;
}

function detailRow(item, index) {
  const body = item && item.skipped
    ? `<p class="hkia-muted">${esc(item.message || '')}</p>`
    : item && item.detail
      ? resultHtml(item.detail)
      : '<p class="hkia-muted">這次結果沒有留下明細。請再按一次「一次跑完全部 API」。</p>';
  return `<tr class="hkia-runall-detail" data-runall-detail="${index}"><td colspan="6">${body}</td></tr>`;
}

export function runAllHtml(run) {
  if (!run) return '';
  const items = run.items || [];
  const required = items.filter((item) => !item.skipped);
  const pass = required.filter((item) => item.ok).length;
  const fail = required.length - pass;
  const skipped = items.length - required.length;
  const total = RUN_ALL_STEPS.length;
  return `<section class="hkia-runall" data-runall>
    <div class="hkia-flow-head">
      <div>
        <h3>全部 API 結果</h3>
        <p class="hkia-muted">${run.running ? `執行中 ${items.length} / ${total}` : `已跑完 ${items.length} 支`} · ${badge(`${pass} PASS`, 'ok')} ${badge(`${fail} FAIL`, fail ? 'error' : 'idle')}${skipped ? ` ${badge(`${skipped} 選用略過`, 'info')}` : ''} · 使用樣本 1（AAT Bulk） · #409 screeningMachine 28947 · 雙擊一列，在下面展開明細；再雙擊收起</p>
      </div>
    </div>
    <table class="hkia-table">
      <thead><tr><th>API</th><th>名稱</th><th>結果</th><th>HTTP</th><th>耗時</th><th>說明</th></tr></thead>
      <tbody>
        ${items.map((item, index) => `<tr data-runall-index="${index}" title="雙擊在這一列下面展開明細">
          <td class="hkia-mono">${esc(item.api)}</td>
          <td>${esc(item.name)}</td>
          <td>${item.skipped ? badge('略過', 'info') : (item.ok ? badge('PASS', 'ok') : badge('FAIL', 'error'))}</td>
          <td class="hkia-mono">${item.skipped ? '—' : esc(item.status || 0)}</td>
          <td class="hkia-mono">${item.skipped ? '—' : `${esc(item.ms)} ms`}</td>
          <td>${esc(item.message || '')}</td>
        </tr>${detailRow(item, index)}`).join('')}
        ${run.running ? `<tr><td colspan="6" class="hkia-muted">下一支執行中…</td></tr>` : ''}
      </tbody>
    </table>
  </section>`;
}
