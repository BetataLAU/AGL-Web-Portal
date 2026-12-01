// ===== test-db-snapshot.js =====
// DB 快照（db/db-dump.sql）回歸測試：確認「執行期臨時表」不會被寫進快照。
//
// 背景：`loading_plan_presence` 是執 PLAN 的線上狀態，前端每 15 秒心跳更新 updated_at。
// 它被寫進快照 → 每次 pre-commit／pre-push hook 重新匯出都判定「快照有變更」→
// push 永遠被取消（無限循環）。本測試確保它（以及未來同類臨時表）維持排除。
//
// 執行方式：node scripts/test-db-snapshot.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const EXPORT_SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'db-export.js'), 'utf8');
const DB_SRC = fs.readFileSync(path.join(ROOT, 'db', 'database.js'), 'utf8');
const DUMP_PATH = path.join(ROOT, 'db', 'db-dump.sql');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log(`  ✔ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

console.log('\n=== DB 快照：排除臨時表 ===');

// --- 1. 匯出程式必須「有」排除清單，且清單含 loading_plan_presence ---
ok(
  'db-export.js 定義 SNAPSHOT_EXCLUDED_TABLES',
  /const SNAPSHOT_EXCLUDED_TABLES\s*=\s*new Set\(\[/.test(EXPORT_SRC)
);
ok(
  'SNAPSHOT_EXCLUDED_TABLES 含 loading_plan_presence',
  /SNAPSHOT_EXCLUDED_TABLES\s*=\s*new Set\(\[[^\]]*'loading_plan_presence'/.test(EXPORT_SRC)
);
ok(
  '資料表清單以 SNAPSHOT_EXCLUDED_TABLES 過濾',
  /allTables\.filter\(\s*\(t\)\s*=>\s*!SNAPSHOT_EXCLUDED_TABLES\.has\(t\.name\)\s*\)/.test(EXPORT_SRC)
);
ok(
  'sqlite_sequence 也過濾掉被排除的表',
  /exportedNames\.has\(r\.name\)/.test(EXPORT_SRC)
);

// --- 2. 排除是安全的：資料表必須由 db/database.js 在啟動時重建 ---
ok(
  'db/database.js 會 CREATE TABLE IF NOT EXISTS loading_plan_presence（排除後仍可重建）',
  /CREATE TABLE IF NOT EXISTS loading_plan_presence/.test(DB_SRC)
);

// --- 3. 實際快照內容 ---
if (!fs.existsSync(DUMP_PATH)) {
  fail += 1;
  console.log('  ✘ 找不到 db/db-dump.sql（請先執行 npm run db:export）');
} else {
  const dump = fs.readFileSync(DUMP_PATH, 'utf8');
  ok(
    '快照不含 loading_plan_presence 的 INSERT',
    !/INSERT INTO "loading_plan_presence"/i.test(dump)
  );
  ok(
    '快照不含 loading_plan_presence 的建表／DDL',
    !/loading_plan_presence\s*\(/.test(dump) && !/CREATE TABLE[^\n]*loading_plan_presence/i.test(dump)
  );
  ok(
    '快照標題列出已排除的臨時表',
    /-- 已排除臨時表[^\n]*loading_plan_presence/.test(dump)
  );

  // 標題宣稱的表數 = 實際 DROP TABLE 數（避免「共 N 張」與內容不一致）
  const declared = (dump.match(/-- 共 (\d+) 張資料表/) || [])[1];
  const dropped = (dump.match(/^DROP TABLE IF EXISTS /gm) || []).length;
  ok(
    `標題表數與實際一致（宣告 ${declared} / 實際 ${dropped}）`,
    String(declared) === String(dropped)
  );

  // sqlite_sequence 只能出現快照內有匯出的表
  const exportedTables = new Set(
    [...dump.matchAll(/^DROP TABLE IF EXISTS "([^"]+)";/gm)].map((m) => m[1])
  );
  const seqNames = [...dump.matchAll(/^INSERT INTO "sqlite_sequence" \("name", "seq"\) VALUES \('([^']+)'/gm)]
    .map((m) => m[1]);
  const orphanSeq = seqNames.filter((name) => name === 'loading_plan_presence' || !exportedTables.has(name));
  ok(
    `sqlite_sequence 無孤兒列（${seqNames.length} 筆）`,
    orphanSeq.length === 0,
    orphanSeq.join(', ')
  );
}

// --- 4. 匯出必須「冪等」：連跑兩次，第二次不能再產生變更 ---
// 這正是原本 push 被擋的直接原因（presence 心跳讓每次都判定有變更）。
console.log('\n=== 匯出冪等性（連續兩次 export）===');
try {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'db-export.js')], {
    cwd: ROOT,
    stdio: 'pipe',
    timeout: 60000,
  });
  const second = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'db-export.js')], {
    cwd: ROOT,
    stdio: 'pipe',
    timeout: 60000,
  }).toString();
  ok('第二次匯出回報「無實質變更」', /無實質變更/.test(second), second.trim().split('\n').pop());
} catch (err) {
  ok('第二次匯出回報「無實質變更」', false, err.message);
}

console.log(`\n=== 結果：${pass} 通過 / ${fail} 失敗 ===`);
process.exit(fail ? 1 : 0);
