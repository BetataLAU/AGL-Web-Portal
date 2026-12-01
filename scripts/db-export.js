// ===== db-export.js =====
// 將 database.db 全部資料匯出為 SQL 快照（db/db-dump.sql）
// 執行方式：node scripts/db-export.js
// 用途：讓開發夥伴能透過 git 同步資料庫內容（二進位檔無法 merge）
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = path.resolve(__dirname, '..', 'database.db');
const DUMP_PATH = path.resolve(__dirname, '..', 'db', 'db-dump.sql');

// 不進快照的表：純「執行期臨時狀態」，每秒都在變，寫進版控只會造成
// pre-commit／pre-push 永遠判定「快照有變更」→ push 被取消（無限循環）。
//   loading_plan_presence：執 PLAN 的線上狀態（前端每 15 秒心跳更新 updated_at），
//   伺服器啟動時由 db/database.js 的 CREATE TABLE IF NOT EXISTS 重建，斷線即移除。
const SNAPSHOT_EXCLUDED_TABLES = new Set(['loading_plan_presence']);

// 將 JS 值轉換為 SQL 字面值（處理字串跳脫 / NULL / 數字 / Buffer）
function sqlValue(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    if (Number.isNaN(val)) return 'NULL';
    return String(val);
  }
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (val instanceof Buffer) return `X'${val.toString('hex')}'`;
  const str = String(val);
  return `'${str.replace(/'/g, "''")}'`;
}

// 產生一筆 INSERT 語句
function sqlInsert(tableName, columns, row) {
  const colList = columns.map((c) => `"${c}"`).join(', ');
  const valList = columns.map((c) => sqlValue(row[c])).join(', ');
  return `INSERT INTO "${tableName}" (${colList}) VALUES (${valList});\n`;
}

console.log(`📦 讀取資料庫: ${DB_PATH}`);

const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('無法開啟資料庫:', err.message);
    process.exit(1);
  }
});

db.serialize(() => {
  db.all(
    `SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    (err, allTables) => {
      if (err) {
        console.error('讀取資料表清單失敗:', err.message);
        db.close();
        process.exit(1);
      }
      if (!allTables.length) {
        console.error('找不到任何資料表（資料庫尚未初始化？）');
        db.close();
        process.exit(1);
      }

      const tables = allTables.filter((t) => !SNAPSHOT_EXCLUDED_TABLES.has(t.name));
      const exportedNames = new Set(tables.map((t) => t.name));

      const lines = [];
      lines.push('-- ==============================================');
      lines.push('-- AGL-Web-Portal 資料庫快照');
      lines.push(`-- 匯出時間: ${new Date().toISOString()}`);
      lines.push(`-- 共 ${tables.length} 張資料表`);
      lines.push('-- 還原方式: npm run db:import');
      lines.push('-- ==============================================');
      lines.push('');
      if (SNAPSHOT_EXCLUDED_TABLES.size) {
        const excluded = [...SNAPSHOT_EXCLUDED_TABLES]
          .filter((name) => allTables.some((t) => t.name === name))
          .join(', ');
        if (excluded) {
          lines.push(`-- 已排除臨時表（執行期狀態，由 db/database.js 啟動時重建）: ${excluded}`);
          lines.push('');
        }
      }

      let tableIndex = 0;

      const processTable = (t) => {
        const tableName = t.name;
        const createSql = (t.sql || '').trim().replace(/;?\s*$/, '') + ';';

        lines.push(`-- ===== 資料表: ${tableName} =====`);
        lines.push(`DROP TABLE IF EXISTS "${tableName}";`);
        lines.push(createSql);
        lines.push('');

        db.all(`PRAGMA table_info("${tableName}")`, [], (colErr, cols) => {
          if (colErr) {
            console.error(`讀取 ${tableName} 欄位失敗:`, colErr.message);
            db.close();
            process.exit(1);
          }
          const columns = cols.map((c) => c.name);
          if (!columns.length) {
            console.log(`  ⚠ ${tableName}: 無欄位，跳過`);
            tableIndex += 1;
            processNext();
            return;
          }

          db.all(`SELECT * FROM "${tableName}"`, [], (rowErr, rows) => {
            if (rowErr) {
              console.error(`讀取 ${tableName} 資料失敗:`, rowErr.message);
              db.close();
              process.exit(1);
            }
            if (rows.length) {
              for (const row of rows) {
                lines.push(sqlInsert(tableName, columns, row));
              }
            } else {
              lines.push('-- (無資料)');
            }
            lines.push('');
            console.log(`  ✔ ${tableName}: ${rows.length} 列`);
            tableIndex += 1;
            processNext();
          });
        });
      };

      const finish = () => {
        // 匯出 AUTOINCREMENT 計數器（sqlite_sequence），確保 id 不重疊
        // sqlite_sequence 沒有 primary key：只取每張表最大的 seq，避免重複列在快照裡不斷累積
        db.all('SELECT name, MAX(seq) AS seq FROM sqlite_sequence GROUP BY name ORDER BY name', (seqErr, seqRows) => {
          // 已排除的表（例如臨時表）連計數器都不寫進快照
          const rows = (seqErr || !seqRows ? [] : seqRows).filter((r) => exportedNames.has(r.name));
          if (rows.length) {
            lines.push('-- ===== sqlite_sequence (AUTOINCREMENT 計數器) =====');
            for (const r of rows) {
              lines.push(sqlInsert('sqlite_sequence', ['name', 'seq'], r));
            }
            lines.push('');
          }
          const newContent = lines.join('\n');
          // 避免「匯出時間」註解造成內容永遠變更：比對時忽略時間戳行
          if (fs.existsSync(DUMP_PATH)) {
            const oldContent = fs.readFileSync(DUMP_PATH, 'utf8');
            const stripTs = (c) => c.replace(/-- 匯出時間: .*/, '-- 匯出時間: <ts>');
            if (stripTs(oldContent) === stripTs(newContent)) {
              console.log(`\n↷ ${DUMP_PATH} 無實質變更（資料內容相同），略過寫入`);
              db.close();
              return;
            }
          }
          fs.writeFileSync(DUMP_PATH, newContent, 'utf8');
          console.log(`\n✅ 匯出完成: ${DUMP_PATH}`);
          console.log('   接著請 commit 並 push 這個檔案，夥伴 pull 後執行 npm run db:import 即可同步資料。');
          db.close();
        });
      };

      const processNext = () => {
        if (tableIndex >= tables.length) {
          finish();
          return;
        }
        processTable(tables[tableIndex]);
      };

      processNext();
    }
  );
});