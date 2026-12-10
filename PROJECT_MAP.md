# AGL-Web-Portal — 專案地圖（詳細版）

> 用途：供 AI Agent 快速定位功能位置，避免探索整個專案。
> 配合 `CLAUDE.md` 使用：新任務先看 CLAUDE.md 摘要，需要細節再查本檔案。
> 修改專案時請同步更新本檔案。

---

## 1. 檔案總覽

### 根目錄

| 檔案 | 說明 |
|------|------|
| `server.js` | Express 入口：靜態服務、JSON body、session、掛載全部 API 前綴（auth / skills / contours / orders / uld-weight / xls-booking / db）；Port 被佔用自動 +1 |
| `package.json` | 名稱 gemini-intro-site；依賴 express / sqlite3 / express-session / bcryptjs / connect-sqlite3 / multer / exceljs / xlsx / pdf-lib / archiver |
| `database.db` | SQLite 資料庫（自動建立，勿手動編輯） |
| `docs/design/order-system-design.md` | 訂單系統設計紀錄（原根目錄 `ORDER_SYSTEM_PLAN.md`）：欄位規格、電力分類、訂單類型邏輯、電郵總結格式（已實作，含「與現況差異」對照） |
| `docs/design/xls-pdf-parallel-prd.md` | Shipper Role「SLI/ELI PDF 多工並行」PRD（已實作，含實作結果摘要） |
| `docs/design/uld-weight-system.md` | **ULD 夾重系統**設計文件（規則／演算法驗算／資料模型／API／UI／限制） |
| `docs/design/uld-weight-phase2-handoff.md` | **ULD 夾重系統 Phase 2 交接**：W1～W5／R1～R4 已完成紀錄、待決 D1～D6、陷阱、驗證指令、新對話提示詞 |
| `docs/design/uld-weight-remaining-work.md` | **ULD 夾重系統「未完成工作」交接**（Phase 3）：R1～R4＋V1／V2／V3 已完成清單、V4 選用項、D3／D5／D6、新陷阱、驗證指令 |
| `docs/design/hkia-cdp-testing-site.md` | **HKIA CDP API 測試平台**實作紀錄（2026-11；BFF／Mock／#409 簽章／Webhook／SSE／CTO 預檢／檔案地圖／限制／驗證指令） |
| `scripts/uld-weight-report-pdf.js` | **夾重表 PDF（R1）**：`buildUldWeightReportPdf()`（A4 直式／CJK 子集／每板不跨頁）；`--selftest` 免伺服器自檢 |
| `scripts/test-uld-weight-calc.js` | 夾重計算邏輯測試（CASE 1–4／多票比例／取整／檢核／拆分／Booking 彙總／比例上下限，101 項） |
| `scripts/test-uld-weight-rcl.js` | RCL 磅單解析測試（表頭偵測／欄位對應／略過規則，28 項） |
| `scripts/test-uld-weight-mawb.js` | MAWB 格式化／檢查碼測試（11 位、航空公司左補 0、前 7 位 mod 7、各種輸入寫法，33 項） |
| `scripts/test-uld-weight-frontend.js` | 夾重前端測試（狀態轉換／渲染／鎖定／邊界／Booking 帶入／套用按鈕／RCL 面板／列印／門檻／上下限／payload id／批次勾選／補建 Booking／版本比對，DOM stub，131 項） |
| `scripts/test-uld-weight-api.js` | 夾重 API 端對端測試（自帶伺服器＋暫存 DB：權限／CRUD／422／409／`GET /bookings`／`report.pdf`／`batch-pdf` ZIP／`sync-bookings` dry_run／`versions` 清單·diff／上下限／明細 id／fresh DB seed，141 項） |
| `scripts/bench-uld-weight-calc.js` | **夾重效能量測（V4 決策）**：只呼叫 `calc.uldComputeSheet()` 量單次耗時（暖機＋median／p95；可 `--ulds/--tickets/--rounds/--clamp-min/--clamp-max/--squeeze`）；`npm run bench:uldweight`。2026-11-06 實測 50×10 = 0.62ms → 不需節流 |
| `scripts/uld-weight-merge-preview.js` | **③ 合併／分配頁版面預覽**：概念圖假資料（4 票 × 3 板）→ `data/work/uldw-merge-preview.html`；`--picked` 多產「已點選 MAWB」、`--demo-hover` 產十字高亮示意，並同時產 37 板壓測 `uldw-merge-preview-37.html`（`npm run preview:uldweight:merge`） |
| `scripts/autostart/start-server.ps1` | **開機常駐啟動器**：檢查 port（`PORT_STRICT=1`）→ 拉起 `node server.js` → 掛掉自動重啟（崩潰迴圈保護）→ log 寫 `data/logs/` |
| `scripts/autostart/install-autostart.ps1` | 安裝自動啟動：登入時工作排程器（被系統拒絕自動退回啟動資料夾 VBS）；`-AtStartup`（管理員）＝SYSTEM 開機時啟動、免登入 |
| `scripts/autostart/status-autostart.ps1` | 檢查自動啟動狀態（工作排程器／捷徑／port／健康檢查／最近 log）；`-Start` 立刻啟動 |
| `scripts/autostart/restart-server.ps1` | 重新啟動伺服器（**免 UAC**：寫觸發檔讓 node 自己結束、啟動器重拉；失效才退回停工作→清 port→再啟動→健康檢查） |
| `scripts/autostart/uninstall-autostart.ps1` | 移除自動啟動設定（不斷開正在跑的伺服器） |
| `lib/restart-guard.js` | **安全重啟守衛**：計 inFlight（SSE 不計）／記 90 秒內的寫入活動（只告知不阻擋）／讓模組註冊背景工作（可附中止函式）／排空（drain，最多 20 秒）／寫結果檔給腳本讀 |
| `lib/job-store.js` | **背景工作記錄（跨重啟）**：工作狀態原子寫入 `data/work/_jobs/<jobId>.json`；開機把 `running` 標成 `interrupted`；供 `/status`、`/download` 在重啟後仍查得到 |
| `scripts/test-restart-guard.js` | 守衛＋工作記錄驗收（23 項：inFlight／SSE／活動窗／busy·abort／「100 人同時操作仍可重啟」／排空與超時／原子寫入·開機掃描·路徑穿越） |
| `scripts/test-api-retry.js` | 前端 `apiFetch` 重啟韌性驗收（9 項：哪些請求重試、哪些不重試、事件派發；vm stub 免瀏覽器） |
| `docs/research/` | 研究抓取產物（`*-latest.txt`，不進版控） |
| `docs/README.md` | 文件索引與分類規則 |
| `README.md` | 專案說明、API 清單、常見問題 |
| `CLAUDE.md` | AI 專案記憶檔（新對話自動載入，含自動開機流程） |
| `PROJECT_MAP.md` | 本檔案：詳細專案地圖 |
| `WORKSPACE_STATE.md` | 工作狀態交接檔（最後 commit、待辦清單） |
| `FILE_INVENTORY.md` | 自動產生的檔案清單（執行 `npm run sync` 更新） |
| `.project-state.json` | 結構快照（sync 引擎比對用，勿手動編輯） |
| `.clineignore` | AI 忽略清單（node_modules、圖片、db 檔等） |
| `scripts/sync-project-state.js` | 同步引擎：掃描專案、偵測結構變更、更新 FILE_INVENTORY |
| `scripts/xls-workflow.js` | **XLS Booking 主流程**（standardizeRows + runWorkflow，re-export 歷史 API）；MAWB# 合併儲存格（一票多行）→ 件數／重量相加 |
| `scripts/xls-utils.js` | XLS 工具（cleanCell / normalizeMawb / 日期 / 電話 / 航班）；`formatSliPcs`／`formatSliWeightKg`（重量 truncate）；`docFlightDate()`（SLI/ELI 航班日期＝實際 −1 天，兩條引擎共用） |
| `scripts/xls-cnee.js` | CNEE 對照區抽取 + 比對 |
| `scripts/xls-report.js` | Report 模板寫入 |
| `scripts/xls-sli-eli.js` | SLI/ELI 填表、PDF 轉換/合併、ZIP 打包 |
| `scripts/xls-exceljs-guard.js` | 讀檔防護：略過異常大的 defined-name 範圍，避免 WPS 檔造成 OOM（上傳／預覽／process 必載） |
| `scripts/pdf-charset.js` | SLI/ELI 字元支援判定（第 0 層淨化＋第 1 層 WinAnsi；與 `@pdf-lib/standard-fonts` 逐筆核對） |
| `scripts/pdf-cjk-font.js` | SLI/ELI CJK 字型解析（fontkit 按需子集；`.ttc` 取單一字型、解析快取；`PDF_CJK`／`SLI_ELI_CJK_FONT`） |
| `scripts/test-xls-preview-formula.js` | 公式／複合儲存格預覽測試（② 預覽與日期顯示，免伺服器） |
| `scripts/test-xls-standard-cols.js` | ③ 標準化預覽欄寬測試（colgroup 預設值／拖曳／localStorage 記憶／寬度夾制／重設，vm stub DOM） |
| `scripts/test-xls-standard-fields.js` | ③ 雙擊修改 MAWB#／DEST／航班號測試（後端 `fieldOverrides`／勾選過濾＋前端套用與渲染，免伺服器） |
| `scripts/test-xls-merged-mawb.js` | **MAWB# 合併儲存格**：範圍解析／一票多行件數重量相加／安全退回／後端 `standardizeRows`／`runWorkflow` 端對端／SLI 重量 truncate／前端接線（免伺服器） |

### 後端 `routes/`

| 檔案 | 說明 |
|------|------|
| `skills.js` | 技能 API（GET /api/skills） |
| `contours.js` | Contour 影像：匯出 `contoursRouter`（/api/contours）與 `contourImageRouter`（/api/contour-image） |
| `auth/auth-router.js` | 登入（User ID **或 Email**）/ 登出 / `/me`、`PUT /me/nav-order`（側邊欄排序）、`GET /audit-log`（admin）、**忘記密碼 6 個端點**（`password-reset/request`・`requests`・`requests/:id/approve`・`requests/:id/reject`・`check`・`complete`，見 §3.5） |
| `auth/users-router.js` | 使用者 CRUD（Email 必填、同公司唯一）、重設密碼（會作廢該使用者未用的重設申請）、啟用停用、**目錄權限 `nav_permissions`**（admin only） |
| `auth/helpers.js` | 角色預設權限、目錄 key 白名單／清理、最後一個 admin 保護、審計日誌 |
| `auth/middleware.js` | `requireAuth` / `requireRole` / `requirePermission` |
| `orders/index.js` | 訂單 Router 入口 + ORD- → AGL- 編號一次性遷移 |
| `orders/orders-router.js` | 訂單 CRUD、搜尋、重複檢查 |
| `orders/companies.js` | 公司/地點 CRUD，`normalizeCategory` |
| `orders/note-templates.js` | 訂單備註文字範本（GET / POST） |
| `orders/utils.js` | MAWB 工具、`generateOrderNo`、`serializeOrder`、`ORDER_SELECT_SQL` |
| `uld-weight.js` | **ULD 夾重 API**：bookings（Booking Record，輸入即篩選用）/ sheets CRUD（明細 **diff 更新**）/ duplicate / lock / **apply（W2 回寫 Booking Record）** / **sync-bookings（V1 補建 Booking，預設 dry_run）** / **versions（V3 歷史版本／diff）** / **import-rcl（W3 RCL 磅單解析）** / **report.pdf（R1 server 端 A4 PDF）** / **loading-sheet.pdf（U3 單板 Loading Sheet）** / **batch-pdf（V2 多張打包 ZIP）**（見 §3.7） |
| `loading-plan/index.js` | **執 PLAN API**：plans CRUD／**封存 `/plans/:id/archive`·RECALL `/plans/:id/recall`（`GET /plans?archived=`）**／items 搬移·就地編輯·複製·bulk·reorder／`/stock`／`/bookings`＋placements／`/placements`／事件流（SSE／輪詢）／`/presence`（詳見 `CLAUDE.md`「執 PLAN」） |
| `xls-booking.js` | **Shipper Role 空運單據 API**：upload / preview / cnee-preview / process（非同步 job）/ status / cancel / download / report-template / cleanup；掛載 `/layout`（版面編輯器） |
| `xls-booking-helpers.js` | xls-booking 共用：DATA_DIR 路徑、Multer、upload session / job Map、讀檔工具 |
| `xls-booking-layout.js` | **SLI/ELI 版面編輯器 API（P5）**：`GET /layout`（fieldmap／預設／樣本／備份／canEdit）、`PUT /layout`（admin/staff，驗證＋自動備份＋寫檔）、`POST /layout/reset`、`POST /layout/preview`（草稿排版＋可選測試 PDF）、`GET /layout/backups`、`GET /layout/background/:page` |
| `hkia-cdp/index.js` | **HKIA CDP 測試平台**：config／`#001`／lint／sign／proxy（#401–#416）／history／refs／pending／mock-reset／health／events（SSE）／simulate-callback；另匯出公開的 `webhookRouter` |
| `hkia-cdp/store.js` | 設定／歷史／Mock 狀態 JSON（`data/hkia-cdp/`，`HKIA_DATA_DIR` 可隔離）、機密遮罩、pending、SSE clients |
| `hkia-cdp/http-client.js` | 15 支 API 定義／`buildPath()`／mTLS（TLS 1.2；合併式 `.pem` 自動偵測）／30 秒逾時／Token 快取／15 req/s 限流／`mtlsStatus()`（憑證 subject・有效期限用 `crypto.X509Certificate` 解析） |
| `hkia-cdp/mock.js` | Local Mock（202＋延遲 Callback；#411 真 PDF；`scenario` 可模擬拒絕／逾時） |
| `hkia-cdp/signature.js` | #409 SHA-256 + RSA-SHA256 簽章（> 4 MB 擋下） |
| `dbviewer.js` | 資料庫檢視器：`isAllowedTable` 白名單保護；單筆/批次編輯與刪除 |

### 前端 `public/`

| 檔案 | 說明 |
|------|------|
| `index.html` | 單一頁面結構 + 頂部工作列（`#topbar`）／目錄抽屜（`#app-sidebar`） |
| `css/base.css` | 主題變數（Light/Dark/Ocean）與全域樣式 |
| `css/layout.css` | 版面與響應式（`body.has-topbar` 時由 `topbar.css` 改寫成抽屜） |
| `css/topbar.css` | 頂部工作列與目錄抽屜（往下展開／往上捲回動畫、遮罩、搜尋過濾、響應式） |
| `css/components.css` | 共用元件 |
| `css/animations.css` | 動畫 |
| `css/orders.css` | 訂單系統樣式（手機優先） |
| `css/dbviewer.css` | 資料庫檢視器樣式 |
| `css/utils/modal.css` | 通用 Modal 樣式 |
| `css/utils/cbm-calculator.css` | CBM 計算機樣式 |
| `css/utils/time-picker.css` | 自訂時間選擇器樣式 |
| `css/utils/autocomplete.css` | 輸入即篩選自動補全樣式 |
| `js/theme.js` | 主題切換 + Ocean 自訂色盤 |
| `js/animations.js` | 動畫效果 |
| `js/skills.js` | 技能頁邏輯 |
| `js/contours.js` | Contour 頁邏輯（`#contour-search-input` **動態搜尋**：打字 debounce 250ms 即查、序號丟棄慢回應、`aria-busy`；datalist 建議值即時收斂；圖片 Modal／下載／分享／ZIP 匯出） |
| `js/chat.js` | AI Playground 邏輯 |
| `js/orders.js` | 訂單系統邏輯（前端主軸） |
| `js/dbviewer.js` | 資料庫檢視器邏輯 |
| `js/main.js` | 共用工具與初始化（`showSection()` 會呼叫 `topbarSetSection()` 同步工作列位置） |
| `js/topbar.js` | 頂部工作列：☰ 開關目錄抽屜（游標離開自動收合）、目前位置、功能搜尋（過濾目錄）、主題循環、全螢幕、回到頁頂、HKT 時鐘 |
| `js/xls-booking-state.js` | XLS Booking：常數/狀態/工具/上傳拖曳/初始化（第一個載入）；**①②③④ 步驟列釘在工作列下方**（`xlsUpdateStepNavPin()`：fixed＋佔位，取代純 CSS sticky） |
| `js/xls-booking-upload.js` | XLS Booking：上傳與檔案列表 |
| `js/xls-booking-preview.js` | XLS Booking：自動偵測欄位、預覽面板、欄位指派 |
| `js/xls-booking-grid.js` | XLS Booking：預覽表格編輯（雙擊/右鍵/復原重做） |
| `js/xls-booking-assign.js` | XLS Booking：拖曳指派欄位 |
| `js/xls-booking-standard.js` | XLS Booking：標準化結果預覽、勾選、CNEE 補值、雙擊修改 MAWB#／DEST／航班號（fieldOverrides）、欄寬拖曳調整（colgroup＋localStorage）、**MAWB# 合併儲存格一票多行的件數／重量合併** |
| `js/xls-booking-workflow.js` | XLS Booking：啟動 job、輪詢、中止、結果呈現（含 PDF 產生方式／退回筆數） |
| `js/utils/xls-merge-cells.js` | **Shipper Role 前後端共用純函式**：解析 ExcelJS 合併範圍、把「MAWB# 是合併儲存格」的多列合成一筆（件數／重量相加、主列取最完整） |
| `js/sli-eli-layout-state.js` | SLI/ELI 版面編輯器：state／幾何（移動縮放對齊吸附）／API／預覽排程 |
| `js/sli-eli-layout-editor.js` | SLI/ELI 版面編輯器：畫布渲染、拖曳縮放、鍵盤、屬性面板、Undo/Redo |
| `js/sli-eli-layout-main.js` | SLI/ELI 版面編輯器：入口、工具列、儲存／還原／測試 PDF、PDF modal |
| `sli-eli-layout.html` | SLI/ELI 版面編輯器獨立頁（Shipper Role Project 的**子功能**，側欄縮排＋「子功能」標籤；底圖拖曳編輯） |
| `js/hkia-cdp.js` | **HKIA CDP 測試平台**入口（分頁／總覽／設定／Callback 監控／SSE／Token 倒數） |
| `js/hkia-cdp/cto-validator.js` | **CTO 預檢（前後端共用 UMD）**：AAT／CPSL／HACTL 規則＋Seal 格式 |
| `js/hkia-cdp/error-codes.js` | **錯誤碼字典（前後端共用 UMD）**：CDP_／GLS_／HACTL 數字碼／HTTP 狀態 |
| `js/hkia-cdp/presets.js` | 測試情境範本（8 個）、UUID／RFC 3339、ULD 文字解析 |
| `js/hkia-cdp/snippets.js` | cURL／JavaScript／Python 片段 |
| `js/hkia-cdp/api.js` | 前端 API 層＋檔案轉 Base64 |
| `js/hkia-cdp/ui.js` | 共用 UI（lint／result／snippets／toast／field） |
| `js/hkia-cdp/flow.js` | Full Flow（#405→#409→#401）＋ Lite Flow（#415／#416）精靈 |
| `js/hkia-cdp/query.js` | 查詢（#402／#406／#410／#411 PDF 預覽／#412）＋單號下拉 |
| `js/hkia-cdp/sit-lookup.js` | **SIT 查詢**：MAWB／documentId／出口訂單號讀回 SIT；本機歷史把 MAWB 對回 documentId |
| `js/hkia-cdp/learn.js` | 互動教學（架構／認證／Flow／Async／JSON 沙盒／錯誤碼搜尋） |
| `css/hkia-cdp.css` | HKIA CDP 樣式 |
| `css/xls-booking.css` | XLS Booking 樣式 |
| `css/sli-eli-layout.css` | SLI/ELI 版面編輯器樣式 |
| `login.html` | 登入頁（原生 fetch 呼叫 /api/auth）；**忘記密碼／申請重設**（`#reset-request-panel`）與 `?reset=<token>` 的**設定新密碼**面板（`#reset-complete-panel`） |
| `users.html` | 使用者管理頁（admin only）；分頁含「🔐 重設申請」（核准 → 一次性連結、拒絕） |
| `js/utils/api.js` | 通用 API 封裝（`apiFetch`，401 自動跳登入） |
| `js/utils/datetime-utils.js` | 日期/時間工具 |
| `js/utils/mawb-utils.js` | MAWB# 驗證/格式化工具 |
| `js/utils/hawb-utils.js` | HAWB# 工具 |
| `js/utils/clipboard-utils.js` | 複製到剪貼簿工具 |
| `js/utils/modal.js` | 通用 Modal（`openModal`） |
| `js/utils/cbm-calculator.js` | CBM 計算機（`openCbmCalculator`） |
| `js/utils/time-picker.js` | 自訂時間選擇器（`setupTimePicker`） |
| `js/utils/autocomplete.js` | 輸入即篩選自動補全（`setupAutocomplete`） |
| `js/auth.js` | 登入狀態、Sidebar 鎖頭與「我的帳號」、導航排序 UI |
| `js/loadsim.js` | **模擬裝板系統**進入點（工具列／貨物表單／待裝清單／摘要／板型設定） |
| `js/loadsim/` | units（cm↔inch，cm 整數顯示）/ geometry（6 方向・重疊・輪廓・支撐・自動疊放・可移動範圍 ±40cm・出界界線）/ uld-specs（板型規格庫）/ state（localStorage＋Undo＋**快照 / 還原**＋**多 ULD 1–4 塊 `units[]`／`activeUnitId`／item `unitId`**）/ **plans（存檔：本機多份・雲端 API・匯出／匯入 JSON・snapshot v2）** / weight（重量／CBM，可指定 `unitId`）/ autoplace / colors / **render3d（3D 主視圖・出界引線・hover 邊長）** / render（2D 剖面＋視圖分派）/ drag（Pointer Events・視角・縮放・方向鍵微調）/ settle（刪除或搬移後落下，`options.unitId`） |
| `css/loadsim.css` | 模擬裝板樣式 |
| `js/uld-weight.js` | **ULD 夾重系統**進入點（清單／編輯、事件委派、列印、PDF 下載（單張／批次 ZIP）、Excel／摘要匯出、`setupUldWeightSection`） |
| `js/uldweight/calc.js` | **夾重計算核心**（純函式 ESM，前後端共用：多票按比例、**比例上下限 clamp**、取整 0.5/1.0、尾差、檢核、依件數拆分） |
| `js/uldweight/state.js` | 夾重表狀態、API↔編輯狀態轉換、PUT payload（帶 DB `id` 供 diff 更新）、跨板拆分 |
| `js/uldweight/render.js` | 清單／編輯畫面渲染（清單含 **批次勾選欄＋全選**）、`refreshComputed()` 局部更新、MAWB 彙總／檢核／合計、列印與 PDF 按鈕；**U1**：工具列「⋯ 更多」、表頭「⚙ 進階」收合、卡片網格＋板序 `01/A`（`unitCode()`）、PLAN／RCL／DIFF 合計（K） |
| `js/uldweight/paste-parse.js` | **貼上多列解析（U2，共用純函式）**：`uldParsePastedRows()`（Tab／逗號／多空白；4／3／2／1 欄；表頭列略過；MAWB 可含空白） |
| `js/uldweight/mawb-format.js` | **MAWB 格式化＋檢查碼驗證（共用純函式）**：`uldMawbDigits()`／`uldNormalizeMawbDigits()`（11 位、航空公司左補 0）／`uldFormatMawb()`（`000-0000 0000`）／`uldMawbCheckDigit()`（前 7 位 mod 7）／`uldValidateMawb()`（EMPTY／LENGTH／TOO_LONG／CHECK_DIGIT） |
| `js/uldweight/api.js` | 夾重 API 呼叫層（含 `fetchBookings()`：Booking Record、`fetchReportPdfBlob()`：R1 PDF 下載、`fetchBatchPdfBlob()`：V2 批次 ZIP、`syncSheetBookings()`：V1 補建 Booking） |
| `js/uldweight/booking-search.js` | **MAWB 從 Booking Record 帶入（W1）**：輸入即篩選（`wireBookingPickers`）、選到後帶入件數／重量／Port 與 `mawb_record_id`、候選清單快取 |
| `js/uldweight/rcl-parse.js` | **RCL 磅單解析（W3，前後端共用純函式）**：表頭偵測、欄位對應（中英關鍵字）、列驗證／略過與重複偵測 |
| `js/uldweight/rcl-import.js` | **RCL 磅單匯入（W3 前端輔助）**：選檔、上傳預覽、改欄位後本機重算、勾選列、ULD# 正規化 |
| `js/uldweight/version-diff.js` | **版本比對（V3，前後端共用純函式）**：快照摘要、欄位級異動比對（表頭／單位／明細；DB id 配對） |
| `css/uld-weight.css` | ULD 夾重樣式 |
| `js/loading-plan.js` | **執 PLAN（Loading Plan）**進入點（雙欄工作台：左＝存貨、右＝PLAN 卡片；`setupLoadingPlanSection`） |
| `js/loading-plan/` | api／state／render／interactions／calc（前後端共用）／paste／order／dim／crd／contour／suggest／realtime；**封存／RECALL** 在 `state.js`（`archivedPlans`／`showArchived`）、`render.js`（`planCard()`／`archivedStamp()`）、`interactions.js`（`archivePlan()`／`recallPlan()`） |
| `css/loading-plan.css` | 執 PLAN 樣式（含封存卡片 `.lp-plan.is-archived`、`♻ RECALL` 按鈕、`.lp-archive-toggle` 封存清單切換） |

---

## 2. 訂單系統詳解

### 資料模型

**companies 表**（公司/地點）
```
id, category ('customer'|'warehouse'|'transport' 等), name, address,
contact_person, phone, email, notes, created_at
```

**templates 表**（範本 — **已停用**：UI/API 已於 2026-08 移除，表保留供 dbviewer 與公司刪除保護）
```
id, name, company_id, cargo_desc, quantity, weight_kg, cbm,
power_type ('no'|'dry'|'lithium'), receiver_name, receiver_phone, notes, created_at
```

**orders 表**（訂單主表）
```
id, order_no, order_type, mawb, hawb, pickup_no,
pickup_company_id, delivery_company_id,   -- 公司關聯
cargo_desc, quantity, weight_kg, cbm,
power_type ('no'|'dry'|'lithium'), power_code (A67/A123/A199/ELI/ELM), power_items,
urgent ('no'|'yes'), receiver_name, receiver_phone, address, notes,
transport_company, status ('pending'|'progress'|'done'|'cancelled'),
created_at, updated_at
```
相容欄位（自動補齊）：`power_items`、`pickup_datetime`、`receiver_note`、`contact_note`

### 訂單編號格式
- 前綴：`ORDER_NO_PREFIX`（在 `utils.js`，目前為 `AGL-`）
- 格式：`AGL-YYYYMMDD-XXX`（`generateOrderNo` 產生）
- 啟動時會把舊 `ORD-` 開頭編號一次性遷移為 `AGL-`

### 電力分類（航空貨運）
| 選擇 | 代碼 |
|------|------|
| 無電 no | - |
| 乾電 dry | A67 / A123 / A199 |
| 鋰電 lithium | ELI / ELM |

### API Endpoint 總表

| Method | Path | 說明 |
|--------|------|------|
| GET | `/api/orders` | 訂單列表（`?search=` 訂單編號/公司名/提單號、`?status=`） |
| GET | `/api/orders/check-duplicate` | 重複檢查（`?mawb=&hawb=&pickup_no=&exclude_id=`） |
| GET | `/api/orders/:id` | 訂單詳情 |
| POST | `/api/orders` | 建立訂單 |
| PUT | `/api/orders/:id` | 更新訂單 |
| DELETE | `/api/orders/:id` | 刪除訂單 |
| GET | `/api/orders/companies` | 公司清單（`?search=&category=`） |
| POST | `/api/orders/companies` | 新增公司 |
| GET | `/api/orders/note-templates` | 備註文字範本（`?search=`） |
| POST | `/api/orders/note-templates` | 新增/更新備註文字範本 |

> 訂單端點皆在 `/api/orders`（`requireAuth`）之下；customer 角色僅能存取自己公司資料。
> 首頁資訊（公開）：`GET /api/app-info` → `{ version, lastUpdated, lastCommitShort, lastCommit }`（版本取 `package.json`、日期取最後一次 git 提交；`index.html` 的 hero-header 以 `Asia/Hong_Kong` 顯示）。
> 其他模組：`/api/auth`、`/api/db`（`db_view`）、
> `/api/xls-booking`（Shipper Role 空運單據，登入；`POST /process` 接受 `engine=overlay|com`）、
> `/api/xls-booking/layout`（SLI/ELI 版面編輯器：`GET /`、`PUT /`、`POST /reset`、`POST /preview`、`GET /backups`、`GET /background/:page`；**寫入需 admin/staff**）。

### 電郵總結（`mailto:` 免設定）
- 自動填收件人（運輸公司 email）、主旨、總結內容
- 支援 `複製總結內容` 用 WhatsApp 等發送
- 格式範例見 `docs/design/order-system-design.md` / `README.md`

---

## 3. 其他後端模組

### dbviewer.js（資料庫檢視器）
- `isAllowedTable(name)`：白名單檢查，防止存取非預期表格
- 支援欄位列出、編輯欄位、刪除（`doDelete`）

---

## 3.5 登入與密碼重設（`routes/auth/` + `login.html` / `users.html`）

- Session 認證（express-session + bcryptjs，SQLite store `db/sessions.db`）；登入帳號欄可填 **User ID 或已登記 Email**（仍需 Company Code —— 公司短碼）。
- **忘記密碼（admin 審批制，2026-12-08）**：不寄信（無 SMTP），改由 admin 產生一次性連結後自行用安全管道交給本人。

| 端點（掛 `/api/auth`） | 權限 | 說明 |
|---|---|---|
| `POST /password-reset/request` | 公開 | 輸入 Company ID ＋ 已登記 Email；**不論帳號是否存在／啟用都回相同訊息**（防列舉）。限流：帳號 1 小時 3 次、IP 15 分鐘 8 次（429 但文字相同）。已有 pending 時回 `already_pending`、不重複建 |
| `GET /password-reset/requests?status=` | admin | 待審清單（`users.html`「🔐 重設申請」分頁／待審數量徽章／主分頁提醒橫幅） |
| `POST /password-reset/requests/:id/approve` | admin | 產生 32-byte 亂數 token（DB 只存 **SHA-256 hash**）、**60 分鐘**、**單次使用**；明文 token 只在這次回應出現，前端以 modal 顯示 `login.html?reset=<token>` ＋複製 |
| `POST /password-reset/requests/:id/reject` | admin | 狀態 `rejected`（可帶 `note`） |
| `GET /password-reset/check?token=` | 公開 | 連結是否有效（回 `valid`／`reason`／`companyCode`／`userId`） |
| `POST /password-reset/complete` | 公開 | 驗證 token → bcrypt 更新 `users.password_hash`、清 `failed_attempts`／`locked_until` → 狀態 `used`；前端導回登入頁並預填 Company ID／User ID |

- 狀態機：`pending → approved → used`，另有 `rejected`／`expired`／`superseded`。
- 自動作廢：同一使用者又有新申請被核准、或 admin 手動按「重設密碼」→ 該使用者所有 `pending`/`approved` 立即失效；刪除使用者會刪掉其申請。
- 資料表：`password_reset_requests`（`token_hash`、`requested_ip`、`requested_at`、`expires_at`、`approved_by/at`、`used_at`、`note`…，`CREATE TABLE IF NOT EXISTS` 於 `db/database.js`）。
- 審計：`password_reset.request`／`approve`／`reject`／`complete` 寫 `audit_log`（`writeAuditLog` 支援無 session 的 actor）。
- `GET /api/auth/audit-log` 原本因掛在 `users-router`（`/api/auth/users`）而 404，已搬回 `auth-router.js`。
- 測試：`npm run test:password-reset`（69 項，自帶伺服器＋暫存 DB）。

## 3.6 模擬裝板系統（前端模擬 ＋ `/api/loadsim` 雲端存檔）

**用途**：裝板前先模擬「貨物擺進某個板型（Contour / ULD）」是否裝得下、是否超出輪廓、是否超重；排好的板可以**存檔**（本機／雲端／JSON）日後拿出來繼續操作。

| 項目 | 說明 |
|------|------|
| 入口 | `public/index.html` 的 `#section-loadsim`（側欄「模擬裝板系統」，**免登入**；只有「存到雲端」需要 admin / staff 登入） |
| 前端 | `public/js/loadsim.js` + `public/js/loadsim/*` + `public/css/loadsim.css` |
| 後端 | `routes/loadsim.js`（`/api/loadsim/plans` CRUD，`requireRole('admin','staff')`）＋ `loadsim_plans` 表（`saved_at`、`snapshot` JSON、件數／重量／利用率彙總） |
| 存檔 | 工具列「💾 存檔」（本機 `localStorage['loadsim-plans-v1']`／雲端）、「📂 我的存檔」（清單：載入／改名／刪除 ＋ 匯出／匯入 JSON）。**1 份存檔＝整個工作區（全部 1–4 塊 ULD 存在同 1 個檔案）**：視窗標題「儲存整份工作區（全部 ULD）」並列出每塊板型與件數；預設名稱 `Q7-00+A1 2026-12-09 01:30`、匯出檔名 `loadsim-Q7-00-A1-202612090130.json`（單 ULD 仍為 `loadsim-Q7-00-<12碼>.json`）。三種位置都存同一份 **snapshot**（`loadsimSnapshot()` v2：`units[]`／`activeUnitId`／每件貨物 `unitId`；板型／板底／單位／貨物尺寸・重量・擺位・旋轉・MAWB／檢查選項／`specOverrides`／`seq`／`savedAt`）；重量・CBM・利用率載入後重算。載入前會 push Undo 歷史（**Ctrl+Z 可回到載入前**），`loadsimApplySnapshot()` 會驗證板型、修復缺號／重複 id、重算 `seq`。本機上限 30 份、同名覆蓋；雲端存檔大小上限 2 MB。雲端清單多 `unit_count`（`loadsim_plans` 新欄位；舊 DB 自動 ALTER）顯示「n 板」，`uld_code` 存「第一塊板型 ×n」 |
| 多 ULD | **同一時間最多 4 塊**（`state.units[]`＋`activeUnitId`，每件貨物 `unitId`）。頂部 `#loadsim-ulds` 分頁列：每塊一張 `.loadsim-uld-tab`（迷你 SVG 俯視圖＋`ULD n`＋板型＋件數／重量／利用率＋超重警示＋`✕` 移除），點分頁切換主畫布，板型／板底各自獨立；`#loadsim-uld-add` 新增（滿 4 塊變灰色）。貨物搬移：明細列下拉「⇄ ULD n」或把整列拖到分頁 → `loadsimAssignItemUnit()`（變回待裝、位置歸零、可 Ctrl+Z），來源那一塊再 `loadsimSettleBoard({ unitId })` 落下。**暫存區共用**：暫存貨物跨 ULD 可見、可拖上任何一塊板（`loadsimStagedItemsAll()`、`stageUnitId`＋`loadsimMapStagePosition()` 換算）；移除 ULD 時暫存貨物會改掛到剩下的第一塊，不會被刪 |
| 視圖 | 預設 **3D**（自行透視投影＋背面剔除＋由遠到近，無 Three.js）；可切「2D 剖面」＝俯視圖（寬 Z × 長 X）＋前視圖（寬 Z × 高 Y） |
| 單位 | 內部一律 cm 浮點；畫面 **cm 取整數**、inch 1 位小數；重量固定 kg（1 位小數） |
| 板型 | `js/loadsim/uld-specs.js` 內建 26 個，**全部依 HACTL 規格圖**（Q7-00 / Q7-02 / Q7-04 / Q3-00 / Q9-01 / Q6-00 / A4-00 / A2-00 / H2-00 / H3-00 / H4-00 / W2-00 / W2-03 / ZA / ZB / ZC / **A1 / A3 / XJ / ZJ / ZQ / ZR / Z2 / Z3 / Z4 / Z5**），尺寸取自 `public/image/HACTL_contour_spec` 圖上的英吋標註（1" = 2.54cm）；`CX_Contour` 的圖只當交叉驗證（ZA/ZB/ZC 的頂面長度）暫不採用 |
| 板型欄位 | `#loadsim-uld-select` 是**動態搜尋輸入框**（原 `<select>`）：接 `utils/autocomplete.js`，輸入即時篩選（代碼或尺寸都可），Enter／Tab／點選套用，`change`／`blur` 無法辨識就還原成目前板型；顯示「代碼　板面尺寸（輪廓 …）」 |
| 板面 vs 輪廓 | `baseL/baseW` = 輪廓上限；貼地（板面）由剖面 y=0 的底邊自動推導（`floorX0/floorX1/floorZ0/floorZ1`、`floorL/floorW`、`flared`）。H2/H3/H4/W2 系列是「底部向外斜擴」型：貼地 125"×96"，外擴 12"/18"/7.5"/30"（W2-03 為 186" 輪廓、板底 125" 置中），地板／格線／夾制／自動放置都用板面 |
| 輪廓 | 兩個剖面多邊形（`profileZ` 寬×高、`profileX` 長×高）以「半平面」判定；凸多邊形直接用所有邊，**凹多邊形（A1 階梯）改用 `loadsimPointInPolygon()` 只認「真的在多邊形外的角」**（`.poly` 掛在 `loadsimBuildPlanes()` 的回傳陣列上）；超出量＝點到該邊的距離 |
| 規則 | 不可重疊、不可懸空（可關）、3D 拖曳自動疊在下方最高支撐面；**最底層（貼地）不可壓在板底 ring track 上（第二層以上不限）**；超出輪廓預設「允許但標紅＋標示超出量＋**紅色區域閃爍**」，可切嚴格模式禁止；超重只警示不阻擋。拖曳可移動範圍＝「板面 ∪ 輪廓」再外擴 40cm（外擴型板型的第二層才推得到 OVERHANG） |
| 出界提示 | 出界區塊（3D 紅色半透明體積＋45° 紅色斜線網底／2D 紅色斜線）**畫在貨物本體之後**（先畫會被 0.94 不透明的貨物蓋掉），3D 端面做背面剔除，透明度隨 `overflowPhase` 弱弱地呼吸；每塊出界區都有 `+xx cm` 標籤，**標籤再用虛線引線連到「界的那一條邊」**（`geometry.loadsimOverflowBoundary()` 算出「貨物剖面 ∩ 超出平面」的線段；3D 取面向鏡頭那一面畫紅線＋圓點，2D 俯視標紅板面邊線、前視標紅輪廓剖面邊），摘要警示列出「#id 方位 +xx cm」，明細列另有「出界」欄 |
| Hover 邊長 | 滑鼠移到貨物上時，**看得見的每一條邊都標長度**：3D `render3d.drawEdgeDims()`（12 條邊中「至少一個相鄰面朝向鏡頭」者，太短 <18px 或同數字 26px 內重複會略過）；2D 俯視／前視各標四條邊（水平＝寬 Z，垂直＝長 X／高 Y，框太小就不標）。浮動 tooltip 的名稱後面帶對應的 **`| #CTN`**。**Contour 本身的邊也一律標長度**：3D `render3d.envelopeEdges()/drawEnvelopeDims()` 把兩個端面的多邊形邊＋擠出方向的邊（座標去重）逐條標在白底 pill 上 |
| 上貨支撐面積 | 上層貨物底面需有 ≥ **50%**（畫面可勾選／調整 0–100，`supportMinPct`，存 localStorage）落在下層頂面；**取消勾選「上貨需壓在下方貨物 X% 面積」＝只要有支撐就不看比例**（仍不可懸空）；多個支撐物以聯集計算，不足時提示「下方支撐面積只有 xx%」；自動疊高也只在合格的那一層停 |
| 單件重量上限 | 可勾選啟用（`itemMaxKg`，預設 1000kg）；取消勾選＝不檢查單件重量（摘要不再列「超過單件上限」） |
| 不可以 up-side-down | 選項在「不可懸空」上方（`#loadsim-no-upside-down`，**預設勾選**）；勾選＝雙擊／`R` 只在「正放 ⇄ 水平轉 90°」（orient 0／1）之間轉，取消＝原本 6 方向循環。明細表在「尺寸」右邊有 **`up-side-down`** 欄（可排序 `data-sort="upside"`），每列 checkbox **載入時記住當下的全域值、之後可逐件切換**（與全域互相獨立）；勾選時若該件已側倒／前倒會順手轉回正放。資料：`state.noUpsideDown`＋`item.noUpsideDown`，快照一併存（`defaultsVersion: 2`；沒有這個欄位的舊快照一律套用新預設 `true`，避免舊預設 `false` 讓使用者看起來像「預設沒勾」） |
| 版面 | ① **新增/修改貨物** 在畫布**左側的窄欄**（`.loadsim-main` flex 橫排＋`.loadsim-side-form` 用 `width:max-content` 自動貼合尺寸列、**右端不留空白**：1 列約 377px、2 列含 ✕ 約 400px；表單內距 7/8px、尺寸列 `flex-wrap:nowrap`＋gap 3px、長/寬/高 38px／重量 46px／件數 38px（**數字框隱藏上下箭頭**）、標籤 0.68rem、選項 0.72rem、名稱／MAWB 在窄欄內填滿、數值＋單位包 `.loadsim-check-value` 一起換行；窄欄覆寫規則放在基礎 `.loadsim-form` 之後；≤1100px 改為上下堆疊、表單全寬；≤640px 尺寸列允許換行）、畫布在右（`.loadsim-view` 吃滿剩餘寬度），畫布下方依序是摘要（`#loadsim-summary-top`：件數／重量 chip＋超重・出界警示）與貨物明細列；① **新增/修改貨物**（`#loadsim-dim-rows` 可「＋ 新增」多列尺寸，名稱下方是 MAWB 欄；長/寬/高輸入框只有 38px（窄欄內；基礎樣式 54px）、重量／件數 46/38px；名稱／MAWB 的標籤是固定寬度的 `<span class="loadsim-form-label">`，兩個輸入框左邊對齊；點明細列會載入表單修改）；② 待裝（`#loadsim-pending`）接在左欄 `.loadsim-options` 下方（**空狀態 `.loadsim-empty` 就在 options 下方**；`.loadsim-bottom` 已移除；≤1100px 左欄含 ② 一起移到畫布上方、`.loadsim-pending` 改橫向卡片）；選項區每項各一行（嚴格模式 → 不可以 up-side-down → 不可懸空 → 上貨需壓 X% 面積 → 單件重量上限，後兩者可勾選啟用）；板型與單位註記留在卡片底部 `#loadsim-summary`。標題列 `.loadsim-title-row` 把說明（`.loadsim-desc`，0.72rem）接在 `<h2>` 後面同一行；工具列 `.loadsim-toolbar` 用 `margin-left:auto`＋`justify-content:flex-end` 靠右（標題列 flex-wrap 換行後仍貼右緣）；送出「＋ 產生貨物／✔ 儲存修改」後**不 focus 表單**（`resetFormRows({focus:false})`／`exitEditMode(true,{focus:false})`）；`.loadsim-stage` 用 `height: clamp(420px, calc(100vh - 220px), 1100px)` 當後備，再由 `loadsim.js` 的 `syncStageHeight()` 補正成「剛好填滿視窗、摘要列貼底」；算式用**捲動容器的內容座標**（`scrollContainerOf()` 找 `.app-layout`，`stageTop = rect.top − scrollerRect.top + scrollTop`），**與頁面捲到哪裡無關**（不會按「產生貨物」就暴增）→ 一進頁面就是最大畫布；工具列另有「板底 薄板／厚板」切換 |
| 暫存區 | **三個**虛線空地（貼地）：**① 板後方**（`baseL` + 30cm 起、深 **260cm**、寬同板寬）、**② 板前方**（板寬/2 + 30cm 起、深 **220cm**、長同板長）、**③ ①×② 延伸的重疊角落**（x 同 ①、z 同 ②）。深度＝基準 130／110cm × `LOADSIM_STAGE_AREA_SCALE`（預設 2＝**面積加倍**，改 1 可還原）→ ①② 面積為原本 2 倍、③ 兩邊都加倍＝4 倍。貨物中心落進去＝`staged`（不算在板上、不計重量、不做輪廓／重疊／支撐／ring 判定，3D/2D 都用虛線灰框畫並標「暫存區①②③」）；`geometry.loadsimStageRects()/loadsimStageAt()/loadsimStageMaxExtent()` 是唯一來源。**三個暫存區由 1–4 塊 ULD 全部共用（2026-12-09）**：暫存貨物在每一塊 ULD 的畫布／明細列／摘要都看得到，可直接拖到任何一塊板上（放上板才歸屬那一塊）；每筆貨物記 `stageUnitId`（座標以哪一塊的板型量出），由 `geometry.loadsimMapStagePosition()` 依「在暫存區內的相對位置」換算到目標 ULD（板面大小不同也不會跑到畫面外） |
| 板底 ring track | 板底四邊的 ring track，**最底層（貼地）不可壓上去，第二層以上不受限**。**與「超出輪廓」同一套處理**：預設允許但標紅（紅色斜線＋`ring +xx cm` 標籤＋閃爍）＋摘要警示＋明細列「出界」欄 `ring +xx`，**嚴格模式才真的擋下**。**薄板**（預設）四邊內縮 2.5"／3" → 內側 120"×90"；**厚板** 3.5"／4" → 118"×88"；工具列「板底 薄板／厚板」切換（`state.plateType`）。`geometry.loadsimRingRect()` 算內框 → `spec.ringRect`、`loadsimRingHitRects()` 算被壓到的帶狀區，`loadsimEvaluatePlacement()` 回 `onRing/ringBlocked`；3D/2D 都畫出琥珀色帶＋內框虛線＋「第一層可裝」尺寸，摘要也列一行 |
| 貨物明細 | 畫布下方的 `#loadsim-item-lines`：每件一行（`#id`／名稱／**MAWB**／尺寸／**CBM**／重量／**出界量**／狀態／**up-side-down**）。CBM＝單件 長×寬×高（`weight.loadsimItemCbm()`，cm³÷10⁶，顯示 3 位小數、可排序）。同一個 MAWB 有多種尺寸時，第一列是 **parent**（顯示 MAWB，右端有 🗑 刪除整個 MAWB），其餘是 **child**（名稱前 `↳` 縮排）；表頭每欄都有 FontAwesome 排序圖示（`fa-sort`／`fa-sort-up`／`fa-sort-down`，升降冪切換、同一個 MAWB 不會被拆開）；列尾 `✕` 刪除單筆尺寸。**點一行 → 該筆（或整個 MAWB）載入 ① 表單修改**，也在畫布上閃爍 5 秒；**直接點畫布上的貨物（未拖動）同樣會載入 ① 表單修改，並讓該件在畫布上閃爍 5 秒**（`drag.js` 的 `deps.onItemClick` → `highlightItem()`＋`loadCargoGroupIntoForm()`；閃爍時間 `HIGHLIGHT_MS = 5000`）。**載入表單不會自動 focus**（`resetFormRows({ focus:false })`／`addDimRow({ focus:false })`），畫布 `pointerdown` 也會 `blurActiveInput()` 把原本的輸入焦點移開 |
| 暫存 | `localStorage['loadsim-state-v1']`（單位／板型／貨物／板型覆寫，開頁自動還原）；另有多份存檔見上方「存檔」（`loadsim-plans-v1` 本機＋`loadsim_plans` 雲端） |
| 刪除／微調 | 明細列刪除後，上方貨物會「物理地」落下（`loadsim/settle.js`，只往下掉、由低到高重算）；選取貨物後方向鍵 ↑↓←→ 移動 **1 個顯示單位**（cm 1cm／inch 2.54cm）：**2D 剖面**固定俯視圖方向（↑ +X／↓ −X／← −Z／→ +Z），**3D 依目前視角**把「螢幕上／右」投影到板面（轉過視角後 ↑ 仍是螢幕往上、→ 仍是螢幕往右），可移動範圍與滑鼠拖曳相同（`geometry.loadsimClampToMoveArea()`：板面 ∪ 輪廓 ±40cm，可以騎出板邊／輪廓），重疊或嚴格模式出界會提示不動 |
| 測試 | `npm run test:loadsim`＝`node scripts/test-loadsim-geometry.js`（139 項）＋`node scripts/test-loadsim-frontend.js`（**248** 項，DOM stub／含 3D、轉視角、拖曳 1:1、出界閃爍與引線、hover 邊長、tooltip CTN#、MAWB 群組／排序（含 CBM）／刪除＋重力、方向鍵（含騎出板邊、3D 螢幕方向）、表單修改與選項開關、畫布高度與捲動無關、存檔 modal 與存到本機、**§35 多 ULD 19 項**、**§36 共用暫存區 9 項**、**§37 存檔＝全部 ULD 6 項**、**§38 不可以 up-side-down 29 項**）＋`node scripts/test-loadsim-plans.js`（**79** 項：快照還原、多 ULD 快照 v1／v2、本機存檔／改名／刪除／上限／空間不足、匯出匯入、雲端 API 呼叫、靜態檢查、**§8 一份存檔含全部 ULD 9 項、§9 靜態 4 項**）；`npm run test:loadsim-api`（401／403／422／404、CRUD、彙總（含 `unit_count`）、審計日誌） |

---
## 3.7 ULD 夾重系統（routes/uld-weight.js + public/js/uldweight/）

**目的**：貨站（HACTL / AAT / CPSL）出 RCL 後，把「RCL 磅重 − 倉庫申報」的差額回填到指定 MAWB（可多票按比例），算出每票最終重量。

- 目標淨重 `R = RCL WT`（**RCL 欄填的就是淨重；Tare 只顯示參考、不從 RCL 扣除**）；磅差 `D = R − Σ 申報重量`
- 取整：**P / X（交板）一律正整數**；**B（散貨）可選 0.5 / 1.0**；尾差預設由申報重量最大的夾重票吸收
- 不檢核 Port（可混裝）；Pre-decl Type **完全手動**（1 板 1 MAWB 也可能是 X）
- 算法只在 `public/js/uldweight/calc.js`（純函式 ESM）；後端以動態 `import()` 載入重算後寫回 `final_weight` / `net_weight` / `diff_weight`

| Method | Path | 說明 |
|---|---|---|
| GET | `/api/uld-weight/bookings?search=&dest=&limit=` | **Booking Record 候選清單（W1）**：只讀 `mawb_records`；`search` 比對 MAWB／HAWB／客戶／DEST／SPL、`limit` 預設 50 上限 500 |
| GET | `/api/uld-weight/sheets?status=&search=` | 夾重表清單（含板數／RCL 總重／淨重／磅差） |
| POST | `/api/uld-weight/sheets` | 新增（`WGT-YYYYMMDD-XX`，預設貨站 CPSL） |
| GET | `/api/uld-weight/sheets/:id` | 明細 + 即時重算 + 檢核 |
| PUT | `/api/uld-weight/sheets/:id` | 整份儲存（有 error → 422；已鎖定 → 409） |
| DELETE | `/api/uld-weight/sheets/:id` | 刪除（鎖定不可刪） |
| POST | `/api/uld-weight/sheets/:id/duplicate` | 複製 |
| POST | `/api/uld-weight/sheets/:id/lock` · `/unlock` | 鎖定／解鎖 |
| POST | `/api/uld-weight/sheets/:id/apply` | **W2 回寫 Booking Record**：僅 `locked`、同票跨板加總覆寫 `mawb_records.gross_weight`、原重量留 `audit_log`、冪等、不動 `orders` |
| POST | `/api/uld-weight/sheets/:id/sync-bookings` | **V1 補建 Booking Record**：沒有連結的票 → Booking Record 已有同號 MAWB 只連結、沒有才建立（`gross_weight` = 夾重後重量、`pcs`、`dest` = 該票 Port）；**預設 dry_run 只回預覽**，`{ dry_run: false }` 才寫；不動 `orders`／不動夾重表重量；同號多筆 → `skipped(duplicate_booking)`；有 error → 422 |
| GET | `/api/uld-weight/sheets/:id/versions` | **V3 版本清單**（新到舊；含 action／status／summary／created_by） |
| GET | `/api/uld-weight/sheets/:id/versions/:versionId` | 單一版本（含 `snapshot`） |
| GET | `/api/uld-weight/sheets/:id/versions/diff?from=&to=` | **V3 異動比對**：`from` 必填、`to` 省略＝對目前內容；欄位級差異由 `public/js/uldweight/version-diff.js` 產生 |
| POST | `/api/uld-weight/sheets/:id/import-rcl` | **W3 RCL 磅單匯入**：上傳 `.xlsx`／`.xlsm`／`.csv`（10MB，記憶體）；只解析不寫 DB；回傳表頭／欄位對應／可建立單位／略過原因；鎖定 → 409 |
| GET | `/api/uld-weight/sheets/:id/report.pdf` | **R1 server 端正式 PDF**：`application/pdf`（`Content-Disposition: attachment`）；草稿與鎖定都能下載；`scripts/uld-weight-report-pdf.js`（A4 直式、CJK 子集、每板不跨頁） |
| GET | `/api/uld-weight/sheets/batch-pdf?ids=…` | **V2 批次 PDF（ZIP）**：`application/zip`（`uld-weight-batch-YYYYMMDD-HHmm.zip`）；ZIP 內每張 `<sheet_no>.pdf` ＋ `manifest.txt`（UTF-8 BOM）；`ids` 省略時用 `status=`／`search=` 篩選；上限 50 張；單張失敗不影響整批（`X-Uld-Weight-Pdf-Count`／`-Failed`）；**路由必須在 `GET /sheets/:id` 之前宣告** |

- 權限：`requireRole('admin', 'staff')`；寫入記 `audit_log`（`uld_weight.*`）
- 資料表：`uld_weight_sheets`（表頭；含 `diff_warn_pct`／`diff_warn_kg` 磅差門檻與 `clamp_min_pct`／`clamp_max_pct` 比例上下限）、`uld_weight_mawbs`（**方案 B：MAWB 申報列**；`dest`／`pcs`／`declared_weight`／`wh_ref`／`auto_alloc`／`is_squeeze`）、`uld_weight_ulds`（收貨單位：P/X 板或 B 散貨）、`uld_weight_items`（每板 × 每 MAWB 的件數與重量分攤）
- 儲存策略（R3）：以 **id 做 diff 更新**（UPDATE／INSERT／DELETE；前端 payload 帶 `id`、新列 `null`；沒帶 id 的舊 payload 會整批重建）；**申報列同理**（`mawb_rows`），沒帶 `mawb_rows` 的舊 payload 保留 DB 既有列（相容）
- 重量分配（方案 B）：`calc.uldAllocateByPcs()`／`calc.uldApplyMawbAllocation()` 依各板件數把申報 WT 分下去（Σ = 申報 WT）；`auto_alloc = 0` 的列保留各板自填重量（舊資料自動長出的列預設 0）
- 前端：`#section-uld-weight` + `public/js/uld-weight.js` + `public/js/uldweight/{state,render,sheet-grid,api,booking-search}.js` + `public/css/uld-weight.css`
  - 編輯畫面兩種版面（`state.ui.view`，預設 `grid`）：**載荷表**（CHARTER LOADING SHEET，**可編輯**：左邊申報列 MAWB／DEST／PCS／WT／W-H／自動／夾重／上數；右邊每板 PCS 與 **WT 都可直接打字**（2026-11-09：打完＝固定那一板、其餘依件數分剩下的申報 WT，該列轉手動）；**板頭可直接左右拖曳換板序**；Enter／Shift+Enter 上下換列；底部 PLAN/RCL/DIFF）／**卡片**（板資料：ULD#／Contour／Tare／RCL Gross／LIH／Pre-decl；MAWB 與申報 WT 唯讀）
  - 「新增 MAWB」列的 MAWB 欄＝**輸入即篩選** Booking Record（選到後帶入件數／重量／Port＋`mawb_record_id`；手動輸入仍可用；`renderEditor()` 尾端 `wireBookingPickers()` 每次重畫重綁）
  - 鎖定後才有「套用到 Booking」按鈕（W2）：`calc.uldBookingTotals()` 彙總後回寫 `mawb_records.gross_weight`，跳出 applied／skipped／conflicts 報告
  - 「⇪ 匯入 RCL」（W3）：上傳磅單 → 面板（表頭列／4 個欄位對應／可勾選單位／略過原因）→ 加入草稿單位（Pre-decl 預設 P）→ 按「儲存」；`rcl-parse.js` 前後端共用
  - 「🖨 列印」（W4）：`@media print`（A4 直式、單欄、每板不跨頁、黑字白底）→ 表頭＋每板 RCL − Tare = 淨重＋每票最終重量＋磅差＋全表合計；草稿／鎖定都能印；輸入框直接印出值（去框線）
  - 「磅差警示 %／kg」（W5）：表頭可調門檻（`diff_warn_pct`／`diff_warn_kg`，預設 2%／100kg，0 或空白＝預設）→ `DIFF_TOO_BIG` 需「% 與 kg 同時超過」；`LIH` 檢核拆成 `LIH_UNIT_MISSING`／`LIH_UNIT_ONLY`／`LIH_UN_CODE_MISMATCH`
  - 「比例下限 %／上限 %」（R2）：多票夾重時單票分攤比例的限制（0＝不限；`calc.uldApplyRatioClamp()` 重分配；無解 → `CLAMP_INFEASIBLE` warn；被限制的比例後面標 `*`）
  - 「⤓ PDF」（R1）：下載 server 端 PDF（`fetchReportPdfBlob()`；不能用 `apiFetch`），草稿／鎖定都能下
  - 「⤓ 批次 PDF」（V2，清單頁）：每列勾選框＋表頭全選 → 工具列按鈕下載 ZIP（`fetchBatchPdfBlob({ ids })`）；
    `manifest.txt` ＋每張 `<sheet_no>.pdf`；勾選存 `state.batchSelected`，只更新計數／按鈕／列底色（不整份重畫）
  - 「⇧ 補建 Booking」（V1，編輯畫面）：把沒連結 Booking 的票反推回 Booking Record（`syncSheetBookings()`）；
    固定「`dryRun:true` 預覽 → confirm → `dryRun:false` 寫入」，草稿／鎖定都能按；同號 MAWB 只連結不重建
  - 「🕘 版本」（V3）：`#uldw-versions` 面板列出 v1…vN（每次建立／儲存／鎖定／解鎖／套用／補建都留，保留最近 30 版）；
    每列「與前一版比／對目前」→ 欄位級差異（表頭／單位／明細；新增綠、刪除紅、修改黃）；只重畫面板、列印不印
- 資料表：`uld_weight_sheets`／`uld_weight_ulds`／`uld_weight_items`／`uld_weight_versions`（V3 快照，`snapshot`／`summary` 為 JSON）
- 測試：`npm run test:uldweight`（calc 101／rcl 28／frontend 131）、`npm run test:uldweight-api`（141 項，含 `batch-pdf` ZIP、`sync-bookings` dry_run、`versions` 清單／diff）、`node scripts/uld-weight-report-pdf.js --selftest`；設計文件 `docs/design/uld-weight-system.md`

---



## 3.8 HKIA CDP 測試平台（routes/hkia-cdp/ + public/js/hkia-cdp/）

香港機場貨運數據平台 Integration Service API v1.27 的測試工作台（側欄「HKIA CDP」，**僅 admin / staff**）。
詳細：`docs/design/hkia-cdp-testing-site.md`；PRD：根目錄 `hkia_cdp_testing_site_prd.md`。

- 架構：瀏覽器 → BFF（本專案，處理 mTLS／Token／簽章／Webhook）→ HKIA Gateway → CTO（AAT／CPSL／HACTL）；
  Local Mock 由後端在 process 內模擬，不需要憑證。
- 狀態儲存：`data/hkia-cdp/config.json`、`history.json`（上限 300）、`mock-state.json`、`certs/`（整包 gitignored）；
  `HKIA_DATA_DIR` 可完全隔離（測試用）。
- 前端分頁：總覽 / Full Flow（#405→#409→#401）/ Lite Flow（#415／#416）/ 查詢（#402／#406／#410／#411 PDF／#412
  ＋ #403・#404・#407・#408）/ Callback 監控 / 設定 / 教學。

| Method | Path | 說明 |
|---|---|---|
| GET / PUT | `/api/hkia-cdp/config` | 讀取（機密遮罩＋`mtls` 憑證狀態）／儲存（空字串＝不變更、`null`＝清除） |
| POST | `/api/hkia-cdp/certs` | 上傳 `.pem`／`.key`（`kind=cert` 或 `key`）→ 檢查 PEM 內容後存 `data/hkia-cdp/certs/` |
| POST | `/api/hkia-cdp/auth/test` | `#001`（Mock 回假 JWT；SIT/Prod 走 mTLS） |
| POST | `/api/hkia-cdp/lint` | CTO 預檢（與前端同一支 validator） |
| POST | `/api/hkia-cdp/sign` | `#409` SHA-256 + RSA-SHA256 |
| POST | `/api/hkia-cdp/proxy` | `{ api, params, body, env?, scenario?, autoSign?, confirmProd? }`；統一回 `{ok,status,response,lint,callback,errors}` |
| GET / DELETE | `/api/hkia-cdp/history` | 歷史（`?type=` 可選 api／callback／auth；DELETE 清空） |
| GET | `/api/hkia-cdp/refs` | 已建立單號（Export Order／Pre-Declaration／MAWB） |
| GET | `/api/hkia-cdp/pending` | 等待 Callback 的請求 |
| POST | `/api/hkia-cdp/mock/reset` | 清空 Mock 單號／影像 |
| GET | `/api/hkia-cdp/health` | 環境／`mTls*` 狀態／憑證問題／Token／pending／SSE／限流 |
| GET | `/api/hkia-cdp/events` | SSE（`history`／`callback`／`token`／`mock-reset`） |
| POST | `/api/hkia-cdp/simulate-callback` | 手動模擬 Callback（admin/staff） |
| POST | `/api/hkia-cdp/webhook` | **公開**（可選 Basic Auth）；HKIA → 本平台 |

- **路由順序**：`/api/hkia-cdp/webhook` 必須掛在 `/api/hkia-cdp`（`requireRole('admin','staff')`）之前（`server.js` 已處理）。
- **SIT 已預填（Air Global）**：設定在 `data/hkia-cdp/config.json`（gitignored）；`GET /config` 回 `mtls`
  （`ok / issues / certInfo`）、`GET /health` 回 `mTlsRequired / mTlsConfigured / mTlsIssues / mTlsCombinedPem`。
  憑證 `air_global_sit_2026.pem` 已放置，私鑰 `air_global_sit_2026.key` 仍需補上；`POST /certs` 會檢查 PEM 內容
  （CSR／憑證／私鑰不可混用），支援「憑證＋私鑰」合併的 `.pem`。
- **Production**：`/proxy` 需 `confirmProd: true`（前端另有 confirm）；環境切換也會二次確認。
- **測試**：`npm run test:hkia-cdp`、`npm run test:hkia-cdp-api`、`npm run test:hkia-cdp-ui`（需 Chrome/Edge，找不到會 SKIP）；
  回歸 `node scripts/test-nav-hierarchy.js`、`node scripts/test-nav-order-frontend.js`、`npm run test:topbar`。

---

## 3.9 執 PLAN（Loading Plan；`routes/loading-plan/` + `public/js/loading-plan/`）

把 `AGL執PLAN.xlsx` 的 copy/paste 配艙工作流搬到 Web（多人同時操作、KPI 自動檢核）。側欄「執 PLAN」→
`#section-loading-plan`，**只需登入（實名登記）、不設角色**。完整規則與 UI 細節見 `CLAUDE.md`「執 PLAN」。

- 業務規則：`P` = Pallet、`C`／`CTNS` = Carton；`lpParsePkgs()` 解析 `17+7P` → 17 cartons ＋ 7 pallets（`CTNS` = 件數未填，不猜 1）；
  owner＝板位實際 owner；PLAN 識別名＝`Flight# / Flight Date / Owner`
- 計算核心：`public/js/loading-plan/calc.js`（ESM 純函式，前後端共用）；`VOL = CBM ÷ 0.006`（cu.ft = `0.028316846592` m³）；
  **合計一律「逐列四捨五入再加總」**（用總 CBM 回算會與 Excel 差 0.9～2.8 kg）；CRD 檢核 **不可遲於 Flight Date**
- 一票 booking 同時只屬於一個 plan（**Move = 改 `plan_id`**，不是複製）；Copy 寫 `split_of_item_id`；
  **重複 MAWB 由後端全域判定**（跨 PLAN／同 PLAN／存貨，封存中的 PLAN 不列入）
- 即時同步：SSE `GET /api/loading-plan/events`（心跳 25 秒、`Last-Event-ID`／`since` 補送）＋ `/events.json` 輪詢降級；
  `presence` 心跳 15 秒（TTL 40 秒）做 **軟鎖**（不硬鎖）；寫入時 `logEvent()` 同時寫 DB 與 `bus.publish()`

| Method | Path | 說明 |
|---|---|---|
| GET | `/api/loading-plan/plans?type=&search=&archived=` | 清單（**預設排除封存**；`archived=1` 只回封存、`archived=all` 全部） |
| GET | `/api/loading-plan/plans/:id` | 單張 plan（含明細、合計） |
| POST | `/api/loading-plan/plans` | 新增 plan（表頭：day／flight／date／owner／contour／上限） |
| PATCH | `/api/loading-plan/plans/:id` | 改表頭（`volume_weight`→`cbm`／`cbm`→`volume_weight`；REMARK 保留換行；CRD 轉 ISO，422 `crd_invalid`／`crd_after_flight`） |
| DELETE | `/api/loading-plan/plans/:id` | 刪除（有明細 → 409；存貨不可刪） |
| POST | `/api/loading-plan/plans/:id/archive` · `/recall` | **封存／RECALL**：只改 `archived_at`／`archived_by`（明細完整保留）；存貨 409、重複呼叫回 `already:true`、寫事件＋`audit_log` |
| POST | `/api/loading-plan/plans/:id/items` | 加入明細（`mawb_record_ids` 或 `item_ids`；**Move 語意**：一票只在一處） |
| POST | `/api/loading-plan/plans/:id/items/bulk` | Excel 貼上（TSV，最多 500 列） |
| POST | `/api/loading-plan/plans/:id/reorder` | 明細排序（拖曳插入位置） |
| PATCH | `/api/loading-plan/items/:id` | 就地編輯（只送 `volume_weight`／`cuft`／`cbm` 其一 → 後端重算另兩個） |
| DELETE | `/api/loading-plan/items/:id` | 預設搬回存貨；`?hard=1` 真刪 |
| POST | `/api/loading-plan/items/:id/copy` | 複製（同 plan 已有同票 → 409） |
| GET | `/api/loading-plan/stock` | 存貨清單（`type='stock'` 的 plan） |
| GET | `/api/loading-plan/bookings?search=` | Booking Record 候選（含 `placements`，MAWB 去空白比對） |
| POST | `/api/loading-plan/bookings` | 新增 Booking Record 並**直接加入存貨**（MAWB 嚴格驗證：11 位＋檢查碼 → 422；重複 409） |
| GET | `/api/loading-plan/placements?mawb=` | 同一票的所有位置（右鍵「📍 查看所有位置」用） |
| GET | `/api/loading-plan/plans/:id/events?since=` | 事件補送 |
| GET | `/api/loading-plan/plans/:id/export.xlsx` | 匯出 Excel（比照原 `AGL執PLAN` 版面／TOTAL SUM 公式／凍結窗格） |
| GET | `/api/loading-plan/events` · `/events.json` | SSE／輪詢降級 |
| POST · DELETE · GET | `/api/loading-plan/presence` | 心跳／離線移除／線上名單 |

- 資料表：`loading_plans`（plan 表頭；`archived_at`／`archived_by` 為封存）、`loading_plan_items`（明細：`cartons`／`pallets`／`pcs_total`、`gross_weight`、`volume_weight`＋`volume_source`、`cbm`／`cuft`、`cargo_receipt`、DG／handling flags、`split_of_item_id`）、`loading_plan_events`（SSE 補送）、`loading_plan_presence`（軟鎖）；`UNIQUE(plan_id, mawb_record_id)`、`mawb_record_id` 允許 NULL；已開 `journal_mode=WAL`＋`busy_timeout=5000`
- 前端：`public/js/loading-plan.js`（入口）＋`public/js/loading-plan/{api,state,dom,render,interactions,dim,crd,contour,paste,order,suggest,realtime}.js`＋`public/css/loading-plan.css`；雙欄（左存貨／右 PLAN 卡片）、拖曳／右鍵／`Ctrl+V` 貼上 Excel／`Ctrl+Z` Undo／checkbox `Shift` 連選；NAV 由 `main.js` 的 `initProtectedSections` 初始化
- 開發用：`npm run preview:loadingplan`（假資料版面預覽）、`npm run import:loadingplan`（Excel 匯入 dry-run，`:apply` 才寫入）、`npm run seed:loadingplan`（3 張 PLAN＋7 票存貨 DUMMY）
- 測試：`npm run test:loadingplan`（calc／crd／dim／paste／suggest／order／demo-data／frontend）、`npm run test:loadingplan-api`（126 項，自帶伺服器＋暫存 DB）

---

## 4. 前端重點

### 訂單前端流程（public/js/orders.js）
1. 表單分步驟（Mobile 優先），大按鈕選擇訂單類型 🚚/📥
2. 公司選取後自動帶出地址/聯絡人/電話（可修改）
3. 帶電項目：按「無電/乾電/鋰電」加入一行，「主類別/代碼」用輸入即篩選自動補全（支援自訂代碼）
4. 列表卡片式顯示、搜尋、狀態篩選、狀態顏色標籤
5. 詳情展開、編輯、複製、刪除、狀態變更
6. 電郵總結（mailto:）與複製總結

### 主題系統
- base.css 定義 CSS 變數，`theme.js` 切換 `data-theme`（light/dark/ocean）
- Ocean 支援色盤自訂主題色

---

## 5. 開發注意事項

- **Callback 風格**：sqlite3 套件用 callback，不要改寫成 async/await
- **無 build step**：前端改完直接 refresh 即可，無需 compile
- **Port 自動 +1**：3000 被佔用會嘗試 3001、3002…
- **中文字串**：全專案以繁體中文為主要 UI 文字
- **路由掛載順序**：Express 依序匹配，`/api/orders/check-duplicate` 必須在 `/:id` 之前（目前 arrange 正確）
- **搜尋上限**：訂單列表 SQL `LIMIT 100`