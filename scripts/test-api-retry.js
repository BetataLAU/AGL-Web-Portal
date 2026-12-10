// ===== 前端 apiFetch 的「重啟韌性」驗收（免瀏覽器）=====
// 伺服器重啟時約有 5~10 秒連不上；apiFetch 會自動重試，避免使用者看到假的「儲存失敗」。
// 用 vm + stub 的 fetch/window 驗證：哪些請求會重試、哪些不會、事件有沒有派發。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'utils', 'api.js'), 'utf8');

let pass = 0;
function ok(name) { pass += 1; console.log(`  ✔ ${name}`); }
function fail(name, err) { console.error(`  ✘ ${name}\n    ${err.message}`); process.exitCode = 1; }

// ---- 建立一個「假的瀏覽器」----
function makeEnv(handler) {
  const events = [];
  const fetched = [];
  const session = {};
  const sandbox = {
    console,
    // 讓重試不真的等 13 秒
    setTimeout: (fn) => { fn(); return 0; },
    FormData: class FormData { constructor() { this.__form = true; } },
    URLSearchParams,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    fetch: async (url, init) => {
      fetched.push({
        url,
        method: (init && init.method) || 'GET',
        body: init && init.body,
        headers: (init && init.headers) || {}
      });
      return handler(url, init, fetched.length);
    },
    sessionStorage: { setItem: (k, v) => { session[k] = v; }, getItem: (k) => session[k] || null }
  };
  sandbox.window = {
    location: { pathname: '/index.html', search: '', hash: '', set href(v) { sandbox.__redirect = v; } },
    dispatchEvent(evt) { events.push(evt); }
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(SRC, ctx, { filename: 'api.js' });
  return { sandbox, events, fetched, session, apiFetch: vm.runInContext('apiFetch', ctx) };
}

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (body === undefined ? {} : body)
  };
}

function networkError() {
  const err = new TypeError('Failed to fetch');
  throw err;
}
(async () => {
  console.log('apiFetch 重啟韌性（public/js/utils/api.js）');

  // 1. GET 連線失敗 → 重試後成功
  try {
    const env = makeEnv((url, init, n) => { if (n <= 2) networkError(); return jsonRes(200, { ok: true, n }); });
    const data = await env.apiFetch('/api/orders');
    assert.strictEqual(data.n, 3, '應該在第 3 次成功');
    assert.strictEqual(env.fetched.length, 3);
    const retrying = env.events.filter((e) => e.type === 'api:retrying');
    const recovered = env.events.filter((e) => e.type === 'api:recovered');
    assert.strictEqual(retrying.length, 2);
    assert.strictEqual(recovered.length, 1);
    assert.deepStrictEqual(retrying.map((e) => e.detail.attempt), [1, 2]);
    ok('1. GET 連線失敗 → 自動重試（2 次後成功），並派發 api:retrying／api:recovered');
  } catch (err) { fail('1. GET 重試', err); }

  // 2. PUT 連線失敗 → 重試（可安全重送）
  try {
    const env = makeEnv((url, init, n) => { if (n <= 1) networkError(); return jsonRes(200, { saved: true }); });
    const data = await env.apiFetch('/api/loading-plan/items/1', { method: 'PUT', body: '{"x":1}' });
    assert.strictEqual(data.saved, true);
    assert.strictEqual(env.fetched.length, 2);
    ok('2. PUT 連線失敗 → 重試（存檔不會因重啟而失敗）');
  } catch (err) { fail('2. PUT 重試', err); }

  // 3. POST 連線失敗 → 不重試（避免重複新增一筆）
  try {
    const env = makeEnv(() => { networkError(); });
    let threw = false;
    try { await env.apiFetch('/api/loading-plan/items', { method: 'POST', body: '{"x":1}' }); }
    catch (e) { threw = true; assert.ok(/Failed to fetch/.test(e.message)); }
    assert.strictEqual(threw, true);
    assert.strictEqual(env.fetched.length, 1, 'POST 連線層失敗不可自動重送');
    ok('3. POST 連線失敗 → 不重試（避免重複新增）');
  } catch (err) { fail('3. POST 不重試', err); }

  // 4. 伺服器明確回 503（沒處理到）→ POST 也重試
  try {
    const env = makeEnv((url, init, n) => (n <= 1 ? jsonRes(503, {}) : jsonRes(200, { created: true })));
    const data = await env.apiFetch('/api/loading-plan/items', { method: 'POST', body: '{"x":1}' });
    assert.strictEqual(data.created, true);
    assert.strictEqual(env.fetched.length, 2);
    ok('4. 伺服器回 503（明確沒處理）→ 連 POST 也重試');
  } catch (err) { fail('4. 503 重試', err); }

  // 5. 業務錯誤（404）→ 不重試，保留 status
  try {
    const env = makeEnv(() => jsonRes(404, { error: '找不到' }));
    let threw = false;
    try { await env.apiFetch('/api/orders/999'); }
    catch (e) { threw = true; assert.strictEqual(e.status, 404); assert.strictEqual(e.message, '找不到'); }
    assert.strictEqual(threw, true);
    assert.strictEqual(env.fetched.length, 1);
    ok('5. 404 業務錯誤 → 不重試，錯誤訊息與 status 保留');
  } catch (err) { fail('5. 404 不重試', err); }

  // 6. 401 → 跳轉登入頁、不重試
  try {
    const env = makeEnv(() => jsonRes(401, { error: '請先登入' }));
    let threw = false;
    try { await env.apiFetch('/api/orders'); } catch (e) { threw = true; assert.ok(/請先登入/.test(e.message)); }
    assert.strictEqual(threw, true);
    assert.strictEqual(env.fetched.length, 1);
    assert.strictEqual(env.sandbox.__redirect, './login.html');
    assert.strictEqual(env.session['login-redirect'], '/index.html');
    ok('6. 401 → 跳轉登入頁（不重試）');
  } catch (err) { fail('6. 401', err); }

  // 7. FormData 上傳：不可自行加 Content-Type（boundary 會壞）；
  //    連線失敗時 POST 不自動重送（保守，避免重複建立上傳工作階段）
  try {
    const env = makeEnv((url, init, n) => { if (n <= 1) networkError(); return jsonRes(200, { uploaded: true }); });
    const fd = new env.sandbox.FormData();
    let threw = false;
    try { await env.apiFetch('/api/xls-booking/upload', { method: 'POST', body: fd }); }
    catch (e) { threw = true; assert.ok(/Failed to fetch/.test(e.message)); }
    assert.strictEqual(env.fetched.length, 1, 'POST 連線失敗不重送');
    assert.ok(threw);
    // 真的送出時（換一個成功的 handler 再看 header）
    const env2 = makeEnv(() => jsonRes(200, { uploaded: true }));
    await env2.apiFetch('/api/xls-booking/upload', { method: 'POST', body: new env2.sandbox.FormData() });
    const headers = env2.fetched[0].headers || {};
    assert.ok(!headers['Content-Type'], 'FormData 不可設 Content-Type（否則 boundary 會錯）');
    // JSON 請求則要設
    const env3 = makeEnv(() => jsonRes(200, {}));
    await env3.apiFetch('/api/orders', { method: 'POST', body: '{}' });
    assert.strictEqual((env3.fetched[0].headers || {})['Content-Type'], 'application/json');
    ok('7. FormData 上傳不加 Content-Type（JSON 請求才加）');
  } catch (err) { fail('7. FormData', err); }

  // 8. 一直連不上 → 重試次數有上限，最後拋錯
  try {
    let calls = 0;
    const env = makeEnv(() => { calls += 1; networkError(); });
    let threw = false;
    const startedAt = Date.now();
    try { await env.apiFetch('/api/orders'); } catch (e) { threw = true; assert.ok(/Failed to fetch/.test(e.message)); }
    assert.strictEqual(threw, true);
    assert.strictEqual(calls, 5, `應為 1 次原始 + 4 次重試（實際 ${calls}）`);
    assert.strictEqual(env.fetched.length, 5);
    assert.ok(Date.now() - startedAt < 2000, 'stub 的 setTimeout 立刻執行，不該真的等');
    ok('8. 一直連不上 → 最多重試 4 次就放棄（不會無限卡住）');
  } catch (err) { fail('8. 重試上限', err); }

  // 9. 使用者自己取消（AbortError）→ 不重試
  try {
    const env = makeEnv(() => { const e = new Error('The user aborted a request.'); e.name = 'AbortError'; throw e; });
    let threw = false;
    try { await env.apiFetch('/api/orders', { signal: {} }); } catch (e) { threw = true; assert.strictEqual(e.name, 'AbortError'); }
    assert.strictEqual(threw, true);
    assert.strictEqual(env.fetched.length, 1);
    ok('9. 使用者取消（AbortError）→ 不重試');
  } catch (err) { fail('9. AbortError', err); }

  console.log(`\n通過 ${pass} 項`);
})();
