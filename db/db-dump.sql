-- ==============================================
-- AGL-Web-Portal 資料庫快照
-- 匯出時間: 2026-12-02T04:57:04.773Z
-- 共 18 張資料表
-- 還原方式: npm run db:import
-- ==============================================

-- ===== 資料表: audit_log =====
DROP TABLE IF EXISTS "audit_log";
CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id TEXT,
      actor_display TEXT,
      action TEXT,
      target_type TEXT,
      target_id TEXT,
      detail TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: companies =====
DROP TABLE IF EXISTS "companies";
CREATE TABLE companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT DEFAULT 'customer',
      name TEXT,
      address TEXT,
      contact_person TEXT,
      phone TEXT,
      email TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      -- 登入用的公司短碼（R4：全新 DB 必須直接有這個欄位，否則 server.js 的 seed-admin
      -- 會比下面的 ALTER TABLE 更早讀取 companies → no such column: company_code → 沒有 admin）
      company_code TEXT
    );

INSERT INTO "companies" ("id", "category", "name", "address", "contact_person", "phone", "email", "notes", "created_at", "company_code") VALUES (1, 'customer', 'AGL Logistics', NULL, NULL, NULL, NULL, NULL, '2026-12-02 04:50:32', 'AGL');


-- ===== 資料表: loading_plan_events =====
DROP TABLE IF EXISTS "loading_plan_events";
CREATE TABLE loading_plan_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER,
      actor_user_id TEXT,
      actor_display TEXT,
      action TEXT NOT NULL,
      payload TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: loading_plan_items =====
DROP TABLE IF EXISTS "loading_plan_items";
CREATE TABLE loading_plan_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL,
      mawb_record_id INTEGER,
      mawb TEXT,
      client TEXT,
      dest TEXT,
      tag TEXT,
      pkgs_text TEXT,
      cartons INTEGER,
      pallets INTEGER,
      pcs_total INTEGER,
      gross_weight REAL DEFAULT 0,
      volume_weight REAL,
      volume_source TEXT DEFAULT 'calc',
      cbm REAL DEFAULT 0,
      cuft REAL DEFAULT 0,
      volume_input_unit TEXT DEFAULT 'cbm',
      cargo_receipt TEXT,
      remark TEXT,
      dg_no_power INTEGER DEFAULT 0,
      dg_966 INTEGER DEFAULT 0,
      dg_967 INTEGER DEFAULT 0,
      dg_969 INTEGER DEFAULT 0,
      dg_970 INTEGER DEFAULT 0,
      h_af INTEGER DEFAULT 0,
      h_fs INTEGER DEFAULT 0,
      h_sc INTEGER DEFAULT 0,
      h_vol INTEGER DEFAULT 0,
      h_ctg INTEGER DEFAULT 0,
      h_xray INTEGER DEFAULT 0,
      section INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      split_of_item_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(plan_id, mawb_record_id)
    );

-- (無資料)

-- ===== 資料表: loading_plan_presence =====
DROP TABLE IF EXISTS "loading_plan_presence";
CREATE TABLE loading_plan_presence (
      conn_id TEXT PRIMARY KEY,
      plan_id INTEGER,
      user_id TEXT,
      display TEXT,
      editing_item_id INTEGER,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: loading_plans =====
DROP TABLE IF EXISTS "loading_plans";
CREATE TABLE loading_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_no TEXT UNIQUE,
      type TEXT DEFAULT 'flight',
      day_code TEXT,
      flight_no TEXT,
      flight_date TEXT,
      etd TEXT,
      owner_company TEXT,
      contour_code TEXT,
      contour_text TEXT,
      contour_qty INTEGER DEFAULT 1,
      contour_known INTEGER DEFAULT 0,
      contour_dims TEXT,
      max_gross_weight REAL,
      max_cbm REAL,
      volume_view TEXT DEFAULT 'vol',
      status TEXT DEFAULT 'draft',
      sort_order INTEGER DEFAULT 0,
      version INTEGER DEFAULT 1,
      archived_at DATETIME,
      archived_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: loadsim_plans =====
DROP TABLE IF EXISTS "loadsim_plans";
CREATE TABLE loadsim_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      uld_code TEXT,
      plate_type TEXT,
      item_count INTEGER DEFAULT 0,
      board_count INTEGER DEFAULT 0,
      total_kg REAL DEFAULT 0,
      gross_kg REAL DEFAULT 0,
      utilization_pct REAL DEFAULT 0,
      saved_at TEXT,
      snapshot TEXT,
      created_by TEXT,
      updated_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: mawb_records =====
DROP TABLE IF EXISTS "mawb_records";
CREATE TABLE mawb_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mawb TEXT,
      hawb TEXT,
      client TEXT,
      dest TEXT,
      pcs INTEGER DEFAULT 0,
      gross_weight REAL DEFAULT 0,
      volume_weight REAL DEFAULT 0,
      cbm REAL DEFAULT 0,
      spl TEXT,
      remark TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    , order_id INTEGER);

-- (無資料)

-- ===== 資料表: note_templates =====
DROP TABLE IF EXISTS "note_templates";
CREATE TABLE note_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      content TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: orders =====
DROP TABLE IF EXISTS "orders";
CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT,
      order_type TEXT,
      mawb TEXT,
      hawb TEXT,
      dest TEXT,
      pickup_no TEXT,
      customer_company_id INTEGER,
      pickup_company_id INTEGER,
      delivery_company_id INTEGER,
      cargo_desc TEXT,
      quantity INTEGER,
      weight_kg REAL,
      cbm REAL,
      cbm_dimensions TEXT,
      power_type TEXT DEFAULT 'no',
      power_code TEXT,
      power_items TEXT,
      urgent TEXT DEFAULT 'no',
      receiver_name TEXT,
      receiver_phone TEXT,
      address TEXT,
      notes TEXT,
      transport_company TEXT,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    , receiver_note TEXT, contact_note TEXT, pickup_datetime TEXT);

-- (無資料)

-- ===== 資料表: skills =====
DROP TABLE IF EXISTS "skills";
CREATE TABLE skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT,
      name TEXT,
      level INTEGER
    );

INSERT INTO "skills" ("id", "category", "name", "level") VALUES (1, '核心能力', '多模態理解與生成', 95);

INSERT INTO "skills" ("id", "category", "name", "level") VALUES (2, '核心能力', '程式碼編寫與除錯', 92);

INSERT INTO "skills" ("id", "category", "name", "level") VALUES (3, '核心能力', '邏輯推理與分析', 90);

INSERT INTO "skills" ("id", "category", "name", "level") VALUES (4, '長處', '上下文處理能力', 95);

INSERT INTO "skills" ("id", "category", "name", "level") VALUES (5, '長處', '自動化工作流程整合', 88);


-- ===== 資料表: templates =====
DROP TABLE IF EXISTS "templates";
CREATE TABLE templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      company_id INTEGER,
      cargo_desc TEXT,
      quantity INTEGER,
      weight_kg REAL,
      cbm REAL,
      power_type TEXT DEFAULT 'no',
      receiver_name TEXT,
      receiver_phone TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: uld_weight_items =====
DROP TABLE IF EXISTS "uld_weight_items";
CREATE TABLE uld_weight_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uld_id INTEGER NOT NULL,
      seq INTEGER DEFAULT 0,
      mawb TEXT,
      mawb_record_id INTEGER,
      port TEXT,
      pcs INTEGER DEFAULT 0,
      declared_weight REAL DEFAULT 0,
      final_weight REAL DEFAULT 0,
      is_squeeze INTEGER DEFAULT 0,
      squeeze_ratio REAL,
      lih_type TEXT DEFAULT 'N',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: uld_weight_mawbs =====
DROP TABLE IF EXISTS "uld_weight_mawbs";
CREATE TABLE uld_weight_mawbs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_id INTEGER NOT NULL,
      seq INTEGER DEFAULT 0,
      mawb TEXT,
      mawb_record_id INTEGER,
      dest TEXT,
      pcs INTEGER DEFAULT 0,
      declared_weight REAL DEFAULT 0,
      wh_ref TEXT,
      auto_alloc INTEGER DEFAULT 1,
      is_squeeze INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: uld_weight_sheets =====
DROP TABLE IF EXISTS "uld_weight_sheets";
CREATE TABLE uld_weight_sheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_no TEXT UNIQUE,
      sheet_date TEXT,
      terminal TEXT DEFAULT 'CPSL',
      flight_no TEXT,
      flight_date TEXT,
      round_px REAL DEFAULT 1,
      round_b REAL DEFAULT 1,
      -- 新 UI：允許使用 0.5kg（1 = 可 0.5；0 = 所有重量只以整數運算）
      allow_half_kg INTEGER DEFAULT 0,
      tail_mode TEXT DEFAULT 'adjust_largest',
      diff_warn_pct REAL DEFAULT 2,
      diff_warn_kg REAL DEFAULT 100,
      -- R2：多票夾重比例的上下限（%，0 = 不限）；寫入時由 calc.js 依此 clamp 比例
      clamp_min_pct REAL DEFAULT 0,
      clamp_max_pct REAL DEFAULT 0,
      handler TEXT,
      remark TEXT,
      status TEXT DEFAULT 'draft',
      created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: uld_weight_ulds =====
DROP TABLE IF EXISTS "uld_weight_ulds";
CREATE TABLE uld_weight_ulds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_id INTEGER NOT NULL,
      seq INTEGER DEFAULT 0,
      kind TEXT DEFAULT 'ULD',
      uld_number TEXT,
      bulk_ref TEXT,
      rcl_no TEXT,
      contour_code TEXT,
      port TEXT,
      pcs INTEGER DEFAULT 0,
      tare_weight REAL DEFAULT 0,
      rcl_gross_weight REAL DEFAULT 0,
      material_weight REAL DEFAULT 0,
      lih_type TEXT DEFAULT 'N',
      predecl_type TEXT DEFAULT 'P',
      squeeze_mode TEXT DEFAULT 'weight',
      net_weight REAL DEFAULT 0,
      diff_weight REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: uld_weight_versions =====
DROP TABLE IF EXISTS "uld_weight_versions";
CREATE TABLE uld_weight_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_id INTEGER NOT NULL,
      version_no INTEGER DEFAULT 1,
      action TEXT,
      status TEXT,
      note TEXT,
      snapshot TEXT,
      summary TEXT,
      created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

-- (無資料)

-- ===== 資料表: users =====
DROP TABLE IF EXISTS "users";
CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT,
      role TEXT DEFAULT 'customer',
      is_active INTEGER DEFAULT 1,
      failed_attempts INTEGER DEFAULT 0,
      locked_until DATETIME,
      last_login_at DATETIME,
      permissions TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, sidebar_nav_order TEXT, sidebar_bg_url TEXT,
      UNIQUE(company_id, user_id)
    );

INSERT INTO "users" ("id", "company_id", "user_id", "password_hash", "display_name", "role", "is_active", "failed_attempts", "locked_until", "last_login_at", "permissions", "created_at", "sidebar_nav_order", "sidebar_bg_url") VALUES (1, 1, 'admin', '$2b$10$IxqdHtuA9XMpUwEWuCOqI./43Hf7UAV1HdqznaMWnrdAmLNmA8bNe', '系統管理員', 'admin', 1, 0, NULL, NULL, NULL, '2026-12-02 04:50:33', NULL, NULL);


-- ===== sqlite_sequence (AUTOINCREMENT 計數器) =====
INSERT INTO "sqlite_sequence" ("name", "seq") VALUES ('companies', 1);

INSERT INTO "sqlite_sequence" ("name", "seq") VALUES ('skills', 5);

INSERT INTO "sqlite_sequence" ("name", "seq") VALUES ('users', 1);

