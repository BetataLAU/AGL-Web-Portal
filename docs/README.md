# 📚 docs — 文件索引與分類規則

> 專案文件的分類準則：**根目錄只放「現役導航文件」**，其餘一律歸入本目錄。
> 新增文件時請先對照下方判準，避免再次散落。

## 根目錄（現役，需隨程式同步更新）

| 檔案 | 角色 | 更新時機 |
|------|------|----------|
| `README.md` | 對外說明（GitHub 首頁）：功能、啟動、API 概覽、常見問題 | 功能/啟動方式變更時 |
| `CLAUDE.md` | AI 專案記憶檔（新對話自動載入，含開機流程） | 結構性變更後（搭配 `npm run sync`） |
| `PROJECT_MAP.md` | 詳細專案地圖：資料模型、API 總表、模組職責 | 同上 |
| `WORKSPACE_STATE.md` | 工作狀態交接：最後 commit、近期里程碑、待辦 REMARK | 任務完成後 |
| `FILE_INVENTORY.md` | 自動產生的檔案清單（**勿手改**） | 由 `npm run sync` 產生 |

## `docs/` 分類

| 目錄 | 放什麼 | 生命週期 |
|------|--------|----------|
| `design/` | 現役功能的設計紀錄／PRD（實作仍會演進，內容需持續補註） | 會更新 |
| `archive/` | 已被實作取代、或僅具歷史價值的規格與 prompt | 只讀，不再更新 |
| `research/` | 研究與外部資料抓取的產物（`*-latest.txt` 為可再生成檔，已列入 `.gitignore`） | 可丟棄 |

### design/

| 檔案 | 說明 |
|------|------|
| `order-system-design.md` | 收/送貨訂單系統原始設計（2026-01，已實作；含「與現況差異」對照表） |
| `xls-pdf-parallel-prd.md` | Shipper Role「SLI/ELI PDF 多工並行」PRD（2026-09 已完成，含實作結果摘要） |
| `xls-sli-eli-overlay-prd.md` | Shipper Role「A4 修正 ＋ PDF 字型瘦身 ＋ 疊字背景/版面編輯器」PRD 與**交接文件**（2026-10-13；P1/P2 已完成並驗證，P3～P5 待做，含驗證指令、陷阱、新對話提示詞） |
| `uld-weight-system.md` | **ULD 夾重系統**設計文件（2026-11；規則、算法驗算、資料模型、API、UI；Phase 1 已實作） |
| `uld-weight-phase2-handoff.md` | **ULD 夾重系統 Phase 2 交接文件**（W1～W5 已完成；含陷阱 §4、驗證指令 §5、手動驗收、新對話提示詞） |
| `uld-weight-remaining-work.md` | **ULD 夾重系統「未完成工作」交接文件**（2026-11-06；R1～R4＋V1／V2／V3 已完成、**V4 已量測結案（不做節流）**、待決 D3／D5／D6、新陷阱、既定規則、驗證指令、新對話提示詞）——**下一輪從這裡開始** |
| `hkia-cdp-testing-site.md` | **HKIA CDP API 測試平台**實作紀錄（2026-11；BFF／Mock／#409 簽章／Webhook／SSE／CTO 預檢／檔案地圖／限制／驗證指令；對應根目錄 `hkia_cdp_testing_site_prd.md`） |
| `loading-plan-handoff.md` | **執 PLAN（Loading Plan）交接**（對齊 main `63d5eee`；Phases 0–5 已完成、CRD／封存／RECALL、Q5 未收錄、四項選配仍未做） |

### archive/

| 檔案 | 說明 |
|------|------|
| （目前無歸檔文件） | 空目錄，保留分類位置 |

### research/

| 檔案 | 說明 |
|------|------|
| （目前無研究快照） | 空目錄，保留分類位置 |

> 研究類抓取腳本的新輸出可寫入 `docs/research/*-latest.txt`（不進版控）。
