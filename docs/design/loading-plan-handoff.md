# 執 PLAN（Loading Plan）交接

> 對齊 main `63d5eee`（2026-11-30）。本檔只記**已經在程式裡的行為**與**明確還沒做的選配**。
> 實作細節的長文仍在 `CLAUDE.md`「執 PLAN」；本檔給新對話當入口。
> 不要依本檔開工做選配（版本快照、delta patch、平板版面、多板配艙、Q5 圖面）。

## 一句話

側欄「執 PLAN」（`#nav-loading-plan` → `#section-loading-plan`）是航班配艙工作台：左邊存貨、右邊 PLAN 卡片。
2026-11-14（`66c9e83`）一次落地計算核心、API、畫面、即時同步、Excel、配艙建議（Phases 0–5）。之後又加上 CRD、封存／RECALL、標題列雙擊與存貨 CRD 位置。

權限：`server.js` 把 `/api/loading-plan` 掛在 `requireAuth` 上，**不設角色**。側欄這項沒有鎖頭。

## 已完成（Phases 0–5）

| 階段 | 內容 | 主要位置 |
|------|------|----------|
| Phase 0 | 計算核心、四張表、Excel 匯入 | `public/js/loading-plan/calc.js`（前後端 `import()` 同一支）、`db/database.js` 的 `loading_plan_*`、`scripts/import-loading-plan-xlsx.js` |
| Phase 1 | plans／明細／存貨／Booking API | `routes/loading-plan/index.js` |
| Phase 2 | 雙欄工作台（拖曳、右鍵、就地編輯、Undo、Shift 連選） | `public/js/loading-plan.js` ＋ `public/js/loading-plan/{api,state,dom,render,interactions,order,dim,contour}.js`、`public/css/loading-plan.css` |
| Phase 3 | SSE、斷線補送、presence 軟鎖、輪詢降級 | `routes/loading-plan/bus.js`、`public/js/loading-plan/realtime.js`、`GET /events` 與 `/events.json` |
| Phase 4 | Excel 貼上／複製 TSV／匯出 xlsx／列印 | `public/js/loading-plan/paste.js`、`GET /plans/:id/export.xlsx` |
| Phase 5 | 一鍵配艙建議（先試算、勾選後才 Move） | `public/js/loading-plan/suggest.js`；工具列「🧮 配艙建議」 |

Phase 0 匯入（`npm run import:loadingplan` 預設 dry-run；`:apply` 才寫入）對 `Yat Loading Plan/AGL執PLAN.xlsx`：
每個 `FLIGHT NO.:` 表頭一張 flight plan（表頭佔連續兩列，只取第一列）；「存貨」是 `type='stock'`。
與航班重複的 MAWB 從存貨移除；跨航班重複保留第一處並列 conflict。VOL 有原值就保留，空白才由 CBM 回算。
當時驗收紀錄：13 張 plan／71 筆；`EK9859` 合計 4,304／5,934／35.62；存貨 49 筆移除 29、留下 20。

### Phase 5 配艙建議實際做了什麼

`suggest.js` 是純函式，不寫 DB。對**一張** PLAN：輸入 G.W／CBM 上限（可只填一個）→ TRY 試算 → 勾選後才 `Move`。
模式是平衡／重量優先／CBM 優先，可「同 DEST 優先」，可「保留現有明細」（只補剩餘容量）。
單票放不下會進 `skipped`。同一輸入用 `id` 當 tie-break，結果穩定。
它**不是**把貨拆進多塊 ULD 的裝板建議（見文末選配）。

### 後來加上、不算新階段

| 日期 | commit | 內容 |
|------|--------|------|
| 2026-11-24 | `58440f4` | CRD（Cargo Ready Date）。明細欄在 CBM 與 REMARK 之間；DB 欄 `loading_plan_items.cargo_receipt` 存 ISO `YYYY-MM-DD`；畫面 `DDMMM`。不可遲於該 PLAN 的 Flight Date（422 `crd_after_flight`／格式錯 `crd_invalid`）。新增 Booking 也可填。按鍵在 `public/js/loading-plan/crd.js`。 |
| 2026-11-24 | `06f6d4b` | 封存／RECALL。`loading_plans.archived_at`／`archived_by`（NULL＝正常）。`POST /plans/:id/archive` 與 `/recall`。存貨不可封存（409）。封存期間不可加明細、貼上、排序、改明細、改表頭。封存的 PLAN 不列入重複 MAWB。 |
| 2026-11-27 | `ac4ca6b` | PLAN 標題列雙擊展開／收合（與箭頭共用 `togglePlanDetail`；不能靠原生 `dblclick`，因為第一次點擊會 `renderAll()` 換掉節點）。搜尋框移到「🧱 PLANS」表頭。當時存貨 CRD 在右下角。 |
| 2026-11-30 | `f08bbe4` | 存貨每筆的 CRD chip 改到**右上角**：`button.lp-stock-crd` 在第一行 `.lp-stock-line` 尾端（`margin-left:auto`、`align-self:flex-start`、`flex-wrap:nowrap`）。統計行 `.lp-stock-meta` 獨立成第二行。`.lp-stock-meta-row` 已移除。 |

其他已在畫面上、寫在 `CLAUDE.md` 的行為（此處不重抄）：Move 不是複製、全域重複 MAWB 標色、REMARK／DIM、`VOL/CBM` 與 `cu.ft/CBM` 切換、合計列逐列四捨五入再加總、Contour 綠 chip。

## 檔案地圖

| 路徑 | 職責 |
|------|------|
| `routes/loading-plan/index.js` | HTTP API |
| `routes/loading-plan/bus.js` | 程序內 EventEmitter，給 SSE 廣播 |
| `public/js/loading-plan.js` | 入口 `setupLoadingPlanSection()`（`main.js` 的 `initProtectedSections` 呼叫） |
| `public/js/loading-plan/calc.js` | 換算、PKGS、plan 標籤、contour 解析、CRD 日期、KPI |
| `public/js/loading-plan/crd.js` | 畫面上的 CRD 按鍵與輸入解析 |
| `public/js/loading-plan/paste.js` | TSV 貼上／複製 |
| `public/js/loading-plan/suggest.js` | 配艙建議 |
| `public/js/loading-plan/realtime.js` | SSE／輪詢／presence |
| `public/css/loading-plan.css` | 樣式（含封存、CRD chip） |
| `scripts/import-loading-plan-xlsx.js` | Excel 匯入 |
| `scripts/seed-loading-plan-demo.js` | DUMMY：3 張 PLAN、20 票 MAWB，另加存貨（`npm run seed:loadingplan`；已有 plan 會拒絕，覆蓋加 `--reset`）。只動 `loading_plan_*` |
| `scripts/loading-plan-preview.js` | `npm run preview:loadingplan` → `data/work/loading-plan-preview.html`（不進版控） |
| `scripts/test-loading-plan-*.js` | 見下方驗證 |

`mawb_records` 是 Booking Record，與 ULD 夾重共用。執 PLAN 的「找／新增 Booking」讀寫這張表。

## API（`/api/loading-plan`，登入即可）

| Method | Path | 說明 |
|--------|------|------|
| GET | `/plans?type=&search=&archived=` | 預設排除封存。`archived=1` 只回封存；`archived=all` 全部 |
| GET | `/plans/:id` | 一張 plan ＋明細＋合計 |
| POST | `/plans` | 新增 flight plan |
| PATCH | `/plans/:id` | 改表頭。成功時 `version = version + 1`（見下方選配說明） |
| DELETE | `/plans/:id` | 有明細 → 409；存貨不可刪 |
| POST | `/plans/:id/archive` | 封存。存貨 → 409；重複呼叫回 `already:true` |
| POST | `/plans/:id/recall` | 取回 |
| POST | `/plans/:id/items` | 加入＝**Move**（`mawb_record_ids` 或 `item_ids`） |
| POST | `/plans/:id/items/bulk` | 貼上，最多 500 列 |
| POST | `/plans/:id/reorder` | 排序 |
| PATCH | `/items/:id` | 只更新 body 有帶的欄位（文字、CRD、件數、重量、體積、DG／handling flags）。體積只送 `volume_weight`／`cuft`／`cbm` 其中相關者，後端重算另外兩個 |
| DELETE | `/items/:id` | 預設搬回存貨；`?hard=1` 真刪 |
| POST | `/items/:id/copy` | 複製。同 plan 已有該 MAWB → 409 |
| GET | `/stock` | 存貨 plan |
| GET | `/bookings?search=` | 搜 `mawb_records`，含 placements |
| POST | `/bookings` | 新增 Booking 並直接加入存貨。MAWB 用 `routes/orders/utils.js` 的 `validateMawb()`；重複 → 409 |
| GET | `/placements?mawb=` 或 `mawb_record_id=` | 這一票在哪些 plan |
| GET | `/plans/:id/events?since=` | 事件 |
| GET | `/plans/:id/export.xlsx` | 依 AGL執PLAN 版面匯出 |
| POST | `/presence` | 心跳 |
| DELETE | `/presence/:connId` | 離線 |
| GET | `/presence` | 目前誰在線 |
| GET | `/events` | SSE（`Last-Event-ID`／`since` 從 `loading_plan_events` 補送） |
| GET | `/events.json` | SSE 失敗時的輪詢 |

封存中的 plan：加明細、bulk、reorder、改明細、改表頭都是 409。

## 資料表

| 表 | 用途 |
|----|------|
| `loading_plans` | `type` flight／stock、航班與 owner、contour、`max_gross_weight`／`max_cbm`、`volume_view`、`version`、`archived_at`／`archived_by` |
| `loading_plan_items` | 明細。`UNIQUE(plan_id, mawb_record_id)`；`mawb_record_id` 可 NULL。`cargo_receipt`＝CRD。`split_of_item_id` 只在複製時寫 |
| `loading_plan_events` | SSE 補送用的事件（`action`＋JSON `payload`） |
| `loading_plan_presence` | 線上與「正在編輯哪一格」（軟鎖，斷線即刪） |

沒有 `loading_plan_versions`。`db/database.js` 有 `PRAGMA journal_mode = WAL` 與 `busy_timeout = 5000`。

`loading_plans.version` 是表頭上的整數，建立時為 1，PATCH 表頭、封存、RECALL 時 +1。**它不是歷史快照，也不能拿來做 diff。**

## 容易看錯的規則

- 一票同時只在一個 plan。從存貨拖進 PLAN、或跨 PLAN 拖曳，都是改 `plan_id`（Move）。只有 Copy 會多一列。
- 合計是**逐列四捨五入再加總**。用總 CBM 回算會和 Excel 差約 1–3 kg。
- `lpParsePkgs()`：`17+7P` → 箱 17＋板 7＝24。`CTNS` → 件數未填（不猜 1）。
- Plan 顯示名：`lpPlanLabel()` → `EK9859 / 14NOV / SKY DRAGON`。
- CRD 空白時游標進入會先帶今天；沒改過就離開不會寫入。存貨 plan 沒有 Flight Date，後端不跑「不可遲於航班日」檢核。
- 重複 MAWB 由後端依正規化號碼判定（跨 PLAN、同 PLAN、存貨）。封存的 PLAN 不算。

## Q5：解析得到，規格庫沒有

`lpContourParse()` 會從表頭雜訊取出代碼，例如 `1 X Q5 '新BSA`、`1 X Q5 / /半板` → `Q5`；`CO-LOAD` → 空代碼。

`lpResolveContourCode(code, knownCodes)` 的 `knownCodes` 來自 `LOADSIM_ULD_SPECS`（`public/js/loadsim/uld-specs.js`，26 個代碼）。
名單裡沒有 `Q5`，所以回傳 `known: false`。畫面是虛線 chip、後面加 ` ?`，title 為「系統未收錄這個板型（可手動輸入上限）」。
點開走 `contour.js` 的 `openContourSpec()`：標題 `板型：Q5（未收錄）`，說明規格庫沒有這張板，不能自動帶尺寸與上限。

`public/image/HACTL_contour_spec/` 底下**沒有檔名含 Q5 的圖**（2026-12-01 對目錄核對）。不要假設已經有 Q5 圖面或尺寸。

## 選配（都還沒做）

`CLAUDE.md` 列了四項。程式裡沒有對應的表、路由或畫面。**不要把下面任何一項當成已完成。**

1. **版本快照／異動比對**  
   沒有快照表，沒有 `/versions` 或 diff API。ULD 夾重的 `uld_weight_versions` 是另一個模組。執 PLAN 的 `loading_plans.version` 只是計數器。

2. **欄位級 delta patch**  
   明細已經可以用 `PATCH /items/:id` 只送有改的欄位，事件 `item.patch` 的 payload 帶 `fields`（body 的 key）。
   這不是另外一層「欄位級 delta」協議，也沒有和版本快照搭配的欄位 diff。選配仍開著，不要為了這項去改現有 PATCH 的語意。

3. **平板版面微調**  
   沒有獨立的平板版面工作。現有 CSS 是桌面雙欄工作台。

4. **多板（多 ULD）配艙**  
   Phase 5 只對一張 PLAN 的 G.W／CBM 上限做 greedy 挑票。沒有把一票拆到多塊 ULD、也沒有多板裝載建議。

## 驗證

對齊 `63d5eee` 時，`CLAUDE.md` 記載的套件數量與程式一致（前端測試實際印出 207 通過）：

```bash
npm run test:loadingplan
# calc 90 ＋ crd 22 ＋ paste 29 ＋ suggest 33 ＋ order 15 ＋ dim 39 ＋ demo 9 ＋ frontend 207
npm run test:loadingplan-api
# 126（自帶伺服器＋暫存 DB）
```

`npm run test:loadingplan` 對應 `package.json` 裡依序執行的八支 `scripts/test-loading-plan-*.js`（不含 API）。
