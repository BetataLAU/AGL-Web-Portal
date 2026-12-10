// ===== 通用 API 封裝 =====
// 統一 fetch 呼叫，自動帶 JSON header、解析 JSON、拋出錯誤訊息
// cache: 'no-store' 防止瀏覽器（尤其手機）快取 GET 回應，確保永遠拿到最新資料
//
// 重啟韌性（2026-12-09）：
//   伺服器重啟（npm run restart / 開機自動啟動）時會有約 5~10 秒完全連不上。
//   若使用者的請求剛好落在這段時間，原本會直接「Failed to fetch」→ 畫面顯示失敗、
//   使用者以為資料沒存到。這裡會自動重試：
//     * 連線層失敗（TypeError，伺服器不在）→ 只重試「可安全重送」的請求
//       （GET／HEAD／PUT／PATCH／DELETE，以及 body 是字串或 FormData 的請求）
//     * 伺服器明確回 502／503／504（沒有處理到這個請求）→ 任何方法都重試
//     * 401（未登入）／4xx（業務錯誤）一律不重試
//   重試期間會派發 window 事件，UI 想顯示「連線中斷，重試中…」可以聽：
//     window.addEventListener('api:retrying', e => ...)   // e.detail = { attempt, method, url }
//     window.addEventListener('api:recovered', () => ...)   // 重試成功（或一開始就正常）
const LOGIN_PAGE_URL = './login.html';
// 已設定跳轉 flag：避免無限重導向（多次 401 連續觸發）
let redirectingToLogin = false;

function redirectToLogin() {
  if (redirectingToLogin) return;
  redirectingToLogin = true;
  // 記錄來源路徑（「不含」origin/port）：
  // 登入成功後可在「同一 port」用相對路徑跳回原頁
  // 避免使用者從其他 port 開啟網站時，登入後被導向錯誤的 port 而失敗
  try {
    sessionStorage.setItem('login-redirect', window.location.pathname + window.location.search + window.location.hash);
  } catch (e) { /* ignore */ }
  window.location.href = LOGIN_PAGE_URL;
}

// ---- 重啟重試設定 ----
// 累計等待 1.2 + 2.5 + 4 + 6 ≈ 13.7 秒，足夠涵蓋「結束 → 啟動器 5 秒後重拉 → 起服務」
const RETRY_DELAYS_MS = [1200, 2500, 4000, 6000];
const RETRYABLE_HTTP = [502, 503, 504];
const SAFE_METHODS = ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 請求 body 能不能安全重送（stream 不行，重送會是空的）
function isReplayableBody(body) {
  if (body === undefined || body === null) return true;
  if (typeof body === 'string') return true;
  if (typeof FormData !== 'undefined' && body instanceof FormData) return true;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return true;
  return false;
}

function isNetworkError(err) {
  // 伺服器不在（重啟中）→ fetch 直接拋 TypeError: Failed to fetch
  // 用 name 判斷是為了跨 realm（iframe／vm）時 instanceof 會失效
  return !!err && (err instanceof TypeError || err.name === 'TypeError');
}

function emitApiEvent(name, detail) {
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch (e) { /* ignore */ }
}

async function apiFetch(url, options = {}) {
  // FormData 上傳（如檔案的 multipart/form-data）時不可指定 Content-Type，
  // 否則會覆蓋瀏覽器自動產生的 boundary，導致伺服器解析失敗（HTTP 400）
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const defaultHeaders = isFormData ? {} : { 'Content-Type': 'application/json' };
  const init = {
    cache: 'no-store',
    headers: defaultHeaders,
    ...options
  };
  const method = String(options.method || 'GET').toUpperCase();
  const canReplay = SAFE_METHODS.includes(method) && isReplayableBody(options.body);

  let res = null;
  let attempt = 0;
  for (;;) {
    try {
      res = await fetch(url, init);
    } catch (err) {
      // 使用者的 AbortController 取消 → 不要重試
      if (err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || '')))) throw err;
      // 連線層失敗：只有「可安全重送」的請求才重試（避免重複新增一筆）
      if (isNetworkError(err) && canReplay && attempt < RETRY_DELAYS_MS.length) {
        const delay = RETRY_DELAYS_MS[attempt];
        attempt += 1;
        emitApiEvent('api:retrying', { attempt, method, url, delay });
        await sleep(delay);
        continue;
      }
      throw err;
    }

    // 伺服器明確表示「沒有處理這個請求」→ 任何方法都可以重送
    if (RETRYABLE_HTTP.includes(res.status) && attempt < RETRY_DELAYS_MS.length) {
      const delay = RETRY_DELAYS_MS[attempt];
      attempt += 1;
      emitApiEvent('api:retrying', { attempt, method, url, delay, status: res.status });
      await sleep(delay);
      continue;
    }
    break;
  }

  if (attempt > 0) emitApiEvent('api:recovered', { attempts: attempt, method, url });

  // 未登入 / session 過期 → 跳轉登入頁
  if (res.status === 401) {
    redirectToLogin();
    throw new Error('請先登入');
  }

  if (!res.ok) {
    let errorMsg = '';
    try {
      const errData = await res.json();
      if (errData.error) errorMsg = errData.error;
    } catch (e) { /* ignore */ }
    // 後端無回傳 JSON（如 Express 預設 HTML error page）→ 附加 HTTP 狀態碼
    if (!errorMsg) errorMsg = `請求失敗（HTTP ${res.status}）`;
    const error = new Error(errorMsg);
    error.status = res.status;   // 讓呼叫端可依狀態碼分支（例如 409 改用其他流程）
    throw error;
  }
  return res.json();
}
