// ===== 安全重啟守衛：單元驗收 =====
// 驗證 lib/restart-guard.js（排空／忙碌／活動／狀態）與 lib/job-store.js（工作記錄可跨重啟）。
//
// 設計重點（2026-12-09 修正後）：
//   重啟**永遠可以執行**，不會因為「有人在工作」被擋。守衛只負責三件有界的事：
//     ① 排空進行中的請求（上限 20 秒）
//     ② 回報背景工作（server.js 給 30 秒寬限，等不到就中止並標記 interrupted）
//     ③ 列出最近寫入的使用者（純告知，不阻擋）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const guard = require('../lib/restart-guard');
const jobStore = require('../lib/job-store');

let pass = 0;
function ok(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    console.error(`  ✘ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('安全重啟守衛（lib/restart-guard.js + lib/job-store.js）');

// ---- 1. 請求計數：finish 後歸零；SSE 不計 ----
function fakeRes() {
  const handlers = {};
  return {
    on(evt, fn) { handlers[evt] = fn; },
    finish() { if (handlers.finish) handlers.finish(); },
    close() { if (handlers.close) handlers.close(); }
  };
}

ok('1.1 一般請求會計入 inFlight，回應後歸零', () => {
  guard.state.inFlight = 0;
  const res = fakeRes();
  guard.trackRequest({ method: 'GET', path: '/api/orders', session: {} }, res, () => {});
  assert.strictEqual(guard.state.inFlight, 1);
  res.finish();
  assert.strictEqual(guard.state.inFlight, 0);
});

ok('1.2 finish 與 close 都觸發時只扣一次', () => {
  guard.state.inFlight = 0;
  const res = fakeRes();
  guard.trackRequest({ method: 'GET', path: '/api/orders', session: {} }, res, () => {});
  res.finish();
  res.close();
  assert.strictEqual(guard.state.inFlight, 0);
});

ok('1.3 SSE 不算進行中的請求（不會卡住排空）', () => {
  guard.state.inFlight = 0;
  guard.trackRequest({ method: 'GET', path: '/api/loading-plan/events', session: {} }, fakeRes(), () => {});
  guard.trackRequest({ method: 'GET', path: '/api/hkia-cdp/events', session: {} }, fakeRes(), () => {});
  assert.strictEqual(guard.state.inFlight, 0);
});

// ---- 2. 活動記錄 ----
function reqSession(user) {
  return { user: user || { company_code: 'AGL', user_id: 'admin', display_name: '系統管理員' } };
}

ok('2.1 PUT／POST 會記為「有人在工作」', () => {
  guard.state.activity.clear();
  guard.trackRequest({ method: 'PUT', path: '/api/uld-weight/sheets/1', session: reqSession() }, fakeRes(), () => {});
  assert.strictEqual(guard.state.activity.size, 1);
  assert.strictEqual(Array.from(guard.state.activity.values())[0].display, '系統管理員');
});

ok('2.2 GET 不算（純瀏覽不是「在工作」）', () => {
  guard.state.activity.clear();
  guard.trackRequest({ method: 'GET', path: '/api/orders', session: reqSession() }, fakeRes(), () => {});
  assert.strictEqual(guard.state.activity.size, 0);
});

ok('2.3 presence 心跳不算（否則開著頁面永遠不能重啟）', () => {
  guard.state.activity.clear();
  guard.trackRequest({ method: 'POST', path: '/api/loading-plan/presence', session: reqSession() }, fakeRes(), () => {});
  assert.strictEqual(guard.state.activity.size, 0);
});

ok('2.4 登入／登出不算', () => {
  guard.state.activity.clear();
  guard.trackRequest({ method: 'POST', path: '/api/auth/login', session: {} }, fakeRes(), () => {});
  guard.trackRequest({ method: 'POST', path: '/api/auth/logout', session: {} }, fakeRes(), () => {});
  assert.strictEqual(guard.state.activity.size, 0);
});

ok('2.5 90 秒前的活動會被清掉', () => {
  guard.state.activity.clear();
  guard.state.activity.set('AGL／old', { display: 'old', method: 'PUT', path: '/x', at: Date.now() - 91 * 1000 });
  guard.state.activity.set('AGL／new', { display: 'new', method: 'PUT', path: '/y', at: Date.now() });
  const st = guard.status();
  assert.strictEqual(st.activeUsers.length, 1);
  assert.strictEqual(st.activeUsers[0].display, 'new');
});

// ---- 3. 忙碌 Provider（回報 + 可中止）----
ok('3.1 註冊的忙碌檢查會出現在 busy（供告知）', () => {
  const off = guard.registerBusyProvider('測試工作', () => ({ count: 2, detail: '2 個進行中' }));
  const st = guard.status();
  assert.strictEqual(st.busy.length, 1);
  assert.strictEqual(st.busy[0].count, 2);
  assert.strictEqual(st.wouldInterrupt.jobs, 2);
  off();
  assert.strictEqual(guard.status().busy.length, 0);
});

ok('3.2 忙碌檢查回傳 null 代表沒事', () => {
  const off = guard.registerBusyProvider('空的', () => null);
  assert.strictEqual(guard.status().busy.length, 0);
  off();
});

ok('3.3 忙碌檢查自己爆錯時要回報、不可吃掉', () => {
  const off = guard.registerBusyProvider('壞掉的', () => { throw new Error('boom'); });
  const st = guard.status();
  assert.strictEqual(st.busy.length, 1);
  assert.ok(/檢查失敗/.test(st.busy[0].detail));
  off();
});

ok('3.4 abortBusy() 會呼叫各 provider 的中止函式', () => {
  let aborted = 0;
  const off = guard.registerBusyProvider('可中止', () => '有工作在跑', () => { aborted += 1; return 3; });
  const result = guard.abortBusy();
  assert.strictEqual(aborted, 1);
  assert.strictEqual(result[0].count, 3);
  off();
  assert.strictEqual(guard.abortBusy().length, 0);
});

// ---- 4. 重啟政策：永遠可以重啟（關鍵修正）----
ok('4.1 完全沒事 → canRestart=true、clean=true', () => {
  guard.state.activity.clear();
  guard.state.inFlight = 0;
  const st = guard.status();
  assert.strictEqual(st.canRestart, true);
  assert.strictEqual(st.clean, true);
});

ok('4.2 有人剛寫入 → 仍然 canRestart=true（只告知，不阻擋）', () => {
  guard.state.activity.clear();
  guard.state.activity.set('AGL／u', { display: 'u', method: 'PUT', path: '/x', at: Date.now() });
  const st = guard.status();
  assert.strictEqual(st.canRestart, true, '最近有人寫入不可以擋重啟');
  assert.strictEqual(st.clean, false, '但可以標示「不是最乾淨的時機」');
  assert.strictEqual(st.wouldInterrupt.users, 1);
});

ok('4.3 有請求進行中 → 仍然 canRestart=true（會被排空，不是被拒絕）', () => {
  guard.state.activity.clear();
  guard.state.inFlight = 2;
  const st = guard.status();
  assert.strictEqual(st.canRestart, true);
  assert.strictEqual(st.wouldInterrupt.requests, 2);
  guard.state.inFlight = 0;
});

ok('4.4 100 人連續操作一小時 → 不會退化成「永久不能重啟」', () => {
  guard.state.activity.clear();
  // 模擬：90 秒內永遠有不同的人剛寫入
  for (let i = 0; i < 100; i++) {
    guard.state.activity.set(`AGL／u${i}`, { display: `u${i}`, method: 'PUT', path: '/x', at: Date.now() - (i % 80) * 1000 });
  }
  const st = guard.status();
  assert.strictEqual(st.activeUsers.length, 100);
  assert.strictEqual(st.canRestart, true, '不論多少人同時在用，都必須可以重啟');
  guard.state.activity.clear();
});

// ---- 5. 排空 ----
async function drainTests() {
  await new Promise((resolve, reject) => {
    guard.state.inFlight = 2;
    let closed = false;
    const fakeServer = { close() { closed = true; } };
    const startedAt = Date.now();
    const p = guard.drain(fakeServer, 3000);
    setTimeout(() => { guard.state.inFlight = 1; }, 300);
    setTimeout(() => { guard.state.inFlight = 0; }, 620);
    p.then((result) => {
      try {
        assert.strictEqual(closed, true, '排空時要先 server.close()');
        assert.strictEqual(result.drained, true);
        assert.ok(result.waitedMs >= 500, `應等到請求結束（實際 ${result.waitedMs}ms）`);
        assert.ok(Date.now() - startedAt >= 500);
        pass += 1;
        console.log('  ✔ 5.1 有進行中的請求 → 等到剩 0 才結束');
        resolve();
      } catch (err) { reject(err); }
    }).catch(reject);
  });

  await new Promise((resolve, reject) => {
    guard.state.inFlight = 3;
    const fakeServer = { close() {} };
    guard.drain(fakeServer, 700).then((result) => {
      try {
        assert.strictEqual(result.drained, false, '超過上限要回報沒排空');
        assert.strictEqual(result.remaining, 3);
        assert.ok(result.waitedMs >= 600);
        pass += 1;
        console.log('  ✔ 5.2 請求一直不結束 → 最多等 0.7 秒就放行（時間有上限）');
        guard.state.inFlight = 0;
        resolve();
      } catch (err) { reject(err); }
    }).catch(reject);
  });

  // ---- 6. job-store：工作記錄可跨重啟 ----
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agl-jobstore-'));
  jobStore.configure(tmp);

  await new Promise((resolve) => {
    jobStore.save('abc123', { kind: 'xls-booking', status: 'running', progress: 42, message: '產生 PDF 中' });
    const rec = jobStore.load('abc123');
    try {
      assert.strictEqual(rec.status, 'running');
      assert.strictEqual(rec.progress, 42);
      pass += 1;
      console.log('  ✔ 6.1 工作記錄可寫入／讀回（重啟後還查得到）');
    } catch (err) { process.exitCode = 1; console.error(`  ✘ 6.1\n    ${err.message}`); }
    resolve();
  });

  await new Promise((resolve) => {
    // 「開機掃描」：跑到一半的 → interrupted
    jobStore.save('run1', { status: 'running', progress: 10 });
    jobStore.save('done1', { status: 'done', progress: 100 });
    const touched = jobStore.markRunningAsInterrupted();
    try {
      assert.ok(touched.includes('run1'), `應標記 run1（實際 ${JSON.stringify(touched)}）`);
      assert.ok(!touched.includes('done1'), '已完成的不可以被動');
      assert.strictEqual(jobStore.load('run1').status, 'interrupted');
      assert.ok(/中斷/.test(jobStore.load('run1').message));
      assert.strictEqual(jobStore.load('run1').result, null, '中斷的工作不該留下半套結果');
      assert.strictEqual(jobStore.load('done1').status, 'done', '已完成的不可以改');
      pass += 1;
      console.log('  ✔ 6.2 開機掃描把「跑到一半」標成 interrupted（已完成的不動）');
    } catch (err) { process.exitCode = 1; console.error(`  ✘ 6.2\n    ${err.message}`); }
    resolve();
  });

  await new Promise((resolve) => {
    // jobId 不可做路徑穿越
    jobStore.save('../../evil', { status: 'running' });
    const files = fs.readdirSync(tmp);
    try {
      assert.ok(!files.some((f) => f.includes('..')), '不可寫出目錄外');
      assert.ok(files.includes('evil.json'), '非法字元應被過濾');
      pass += 1;
      console.log('  ✔ 6.3 jobId 含路徑字元會被過濾（不可寫出目錄外）');
    } catch (err) { process.exitCode = 1; console.error(`  ✘ 6.3\n    ${err.message}`); }
    resolve();
  });

  await new Promise((resolve) => {
    // 原子寫入：不可留 .tmp 殘檔
    jobStore.save('atom', { status: 'running' });
    const files = fs.readdirSync(tmp);
    try {
      assert.ok(!files.some((f) => f.endsWith('.tmp')), '不該留下 .tmp');
      pass += 1;
      console.log('  ✔ 6.4 寫入是原子的（不留 .tmp 殘檔，避免重啟時讀到半個 JSON）');
    } catch (err) { process.exitCode = 1; console.error(`  ✘ 6.4\n    ${err.message}`); }
    resolve();
  });

  await new Promise((resolve) => {
    // 壞掉的 JSON 不可讓流程爆掉
    fs.writeFileSync(path.join(tmp, 'broken.json'), '{not json', 'utf8');
    try {
      assert.strictEqual(jobStore.load('broken'), null);
      assert.ok(Array.isArray(jobStore.list()));
      pass += 1;
      console.log('  ✔ 6.5 損壞的記錄檔不會讓流程爆掉（回 null）');
    } catch (err) { process.exitCode = 1; console.error(`  ✘ 6.5\n    ${err.message}`); }
    resolve();
  });

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

drainTests().then(() => {
  console.log(`\n通過 ${pass} 項`);
}).catch((err) => {
  console.error(`  ✘ 排空測試失敗：${err.message}`);
  process.exitCode = 1;
});
