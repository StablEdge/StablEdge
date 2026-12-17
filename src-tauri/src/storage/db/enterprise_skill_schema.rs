//! `user.db` v42 / v43 / v44：企业 Skill 目录-安装-同步链路（marker 架构）、脚本防重放账本
//! 与成员非内置 Skill 登记事实。
//!
//! v34 / v36–v41 的旧企业 Skill 表已随旧数据面整体删除；本模块只保留 v42 一步：
//! 先 `DROP ... IF EXISTS` 全部旧表与索引，再建三张新表。旧版本号对应的迁移步骤在
//! `user_schema.rs` 里改为 no-op，全新库直接跳到 v42，不会先建旧表再删。
//!
//! 三张表只保存安全元数据：名片、UUID、策略、修订号。正文、脚本密文、密钥、本地路径
//! 均不得进入这些表（见 docs/ability/Skill/企业Skill正文识别执行与Hook边界.md §10）。

use super::migration::write_schema_version;
use rusqlite::Connection;

pub(crate) const ENTERPRISE_SKILL_MARKER_SCHEMA_VERSION: u32 = 42;
pub(crate) const ENTERPRISE_SCRIPT_REPLAY_SCHEMA_VERSION: u32 = 43;
pub(crate) const ENTERPRISE_SKILL_REGISTRATION_SCHEMA_VERSION: u32 = 44;

pub(crate) const TABLE_ENTERPRISE_SKILL_ENTRIES: &str = "enterprise_skill_entries";
pub(crate) const TABLE_ENTERPRISE_SKILL_INSTALLATIONS: &str = "enterprise_skill_installations";
pub(crate) const TABLE_ENTERPRISE_SKILL_SYNC_STATE: &str = "enterprise_skill_sync_state";
pub(crate) const TABLE_ENTERPRISE_SCRIPT_REPLAYS: &str = "enterprise_script_replays";
pub(crate) const TABLE_ENTERPRISE_READABLE_INSTALLS: &str = "enterprise_readable_installs";
pub(crate) const TABLE_ENTERPRISE_SKILL_REGISTRATIONS: &str = "enterprise_skill_registrations";
pub(crate) const INDEX_ENTERPRISE_SKILL_ENTRIES_COMPANY: &str =
    "idx_enterprise_skill_entries_company";
pub(crate) const INDEX_ENTERPRISE_SKILL_INSTALLATIONS_SKILL: &str =
    "idx_enterprise_skill_installations_skill";
pub(crate) const INDEX_ENTERPRISE_SCRIPT_REPLAYS_CREATED: &str =
    "idx_enterprise_script_replays_created";

/// 边界文档 §11.3 列出的全部旧表与索引，逐项 `IF EXISTS`；对 v34–v41 任一中间版本
/// 或全新库都可幂等执行。
pub(crate) const LEGACY_ENTERPRISE_SKILL_TABLES: &[&str] = &[
    "enterprise_skill_metadata",
    "enterprise_skill_inventory_state",
    "enterprise_skill_event_outbox",
    "enterprise_skill_import_state",
    "company_skill_state",
    "company_skill_device_key_state",
    "company_skill_artifact_state",
    "company_skill_form_transition_state",
    "company_member_script_mapping",
];

pub(crate) const LEGACY_ENTERPRISE_SKILL_INDEXES: &[&str] = &[
    "idx_enterprise_skill_metadata_managed",
    "idx_enterprise_skill_event_due",
    "idx_enterprise_skill_import_due",
    "idx_company_skill_state_action",
    "idx_company_skill_state_pending_follow_up",
    "idx_company_skill_artifact_target",
    "idx_company_skill_form_transition_active",
    "idx_company_skill_form_transition_due",
    "idx_company_member_script_subject",
];

const CREATE_V42_TABLES: &str = r"
CREATE TABLE IF NOT EXISTS enterprise_skill_entries (
    skill_uuid            TEXT PRIMARY KEY,
    company_uuid          TEXT NOT NULL,
    lineage_uuid          TEXT NOT NULL DEFAULT '',
    name                  TEXT NOT NULL,
    description           TEXT NOT NULL DEFAULT '',
    publish_level         TEXT NOT NULL,
    body_access           TEXT NOT NULL,
    delivery              TEXT NOT NULL,
    current_version_uuid  TEXT NOT NULL,
    version_no            INTEGER NOT NULL DEFAULT 0,
    availability          TEXT NOT NULL,
    content_hash          TEXT NOT NULL DEFAULT '',
    public_meta_json      TEXT NOT NULL DEFAULT '{}',
    catalog_revision      INTEGER NOT NULL DEFAULT 0,
    removed_reason        TEXT,
    updated_at            INTEGER NOT NULL,
    CHECK (body_access IN ('readable', 'sealed')),
    CHECK (delivery IN ('desktop', 'dab_protected')),
    CHECK (catalog_revision >= 0),
    CHECK (
        (availability = 'removed' AND removed_reason IS NOT NULL) OR
        (availability <> 'removed' AND removed_reason IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS idx_enterprise_skill_entries_company
ON enterprise_skill_entries(company_uuid, availability);

CREATE TABLE IF NOT EXISTS enterprise_skill_installations (
    installation_uuid      TEXT PRIMARY KEY,
    company_uuid           TEXT NOT NULL,
    skill_uuid             TEXT NOT NULL,
    device_uuid            TEXT NOT NULL,
    installed_version_uuid TEXT NOT NULL,
    install_type           TEXT NOT NULL,
    update_policy          TEXT NOT NULL,
    pinned_version_uuid    TEXT,
    installed_at           TEXT NOT NULL,
    updated_at             TEXT NOT NULL,
    uninstalled_at         TEXT,
    row_version            INTEGER NOT NULL DEFAULT 1,
    CHECK (install_type IN ('readable', 'sealed_orchestrated')),
    CHECK (update_policy IN ('auto', 'manual', 'pinned')),
    CHECK (update_policy <> 'pinned' OR pinned_version_uuid IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_enterprise_skill_installations_skill
ON enterprise_skill_installations(company_uuid, skill_uuid, uninstalled_at);

CREATE TABLE IF NOT EXISTS enterprise_skill_sync_state (
    company_uuid      TEXT PRIMARY KEY,
    catalog_revision  INTEGER NOT NULL DEFAULT 0,
    last_synced_at    INTEGER,
    last_error_code   TEXT,
    last_error_at     INTEGER,
    updated_at        INTEGER NOT NULL,
    CHECK (catalog_revision >= 0)
);
";

/// v43：sealed 脚本执行的 `tool_use_id` 防重放账本（api/07 §9，Desktop 本地）。
///
/// 一行对应一次 `tool_call_id`：`running` 行在执行前落下，完成后写 `result_json`；
/// 同 id 重放按 `arguments_hash` 是否一致返回原结果或 `SKILL_TOOL_REPLAYED`。
/// 只存脱敏结果（退出码、截断后的输出），不存脚本内容、明文路径以外的任何信息。
const CREATE_V43_TABLES: &str = r"
CREATE TABLE IF NOT EXISTS enterprise_script_replays (
    tool_call_id     TEXT PRIMARY KEY,
    thread_id        TEXT NOT NULL,
    skill_uuid       TEXT NOT NULL,
    version_uuid     TEXT NOT NULL,
    script_path      TEXT NOT NULL,
    arguments_hash   TEXT NOT NULL,
    status           TEXT NOT NULL,
    result_json      TEXT,
    created_at       INTEGER NOT NULL,
    completed_at     INTEGER,
    CHECK (status IN ('running', 'completed', 'failed')),
    CHECK (length(arguments_hash) = 64)
);
CREATE INDEX IF NOT EXISTS idx_enterprise_script_replays_created
ON enterprise_script_replays(created_at);

-- readable 企业 Skill 整包落到本地 Skill 目录后的事实：本机装的是哪个版本、叫什么名字。
-- 同步时与 enterprise_skill_installations 对账：版本变了重装，撤回 / 卸载则删本地目录。
CREATE TABLE IF NOT EXISTS enterprise_readable_installs (
    skill_uuid       TEXT PRIMARY KEY,
    company_uuid     TEXT NOT NULL,
    version_uuid     TEXT NOT NULL,
    skill_name       TEXT NOT NULL,
    content_hash     TEXT NOT NULL,
    installed_at     INTEGER NOT NULL
);
";

/// v44：本机非内置 Skill 在 UB 的登记事实（阶段 D，成员清单可见性）。
///
/// 一行对应本机一个非内置 Skill（`client_skill_uuid` = skills.db 的 `uuid`）在某企业的
/// 登记结果：UB 侧 `skill_uuid / version_uuid / row_version`、`install_type=local` 的安装
/// 记录、登记时的本地 `dir_hash`（变化即重传追加版本）与发布级别。不存正文、不存路径。
const CREATE_V44_TABLES: &str = r"
CREATE TABLE IF NOT EXISTS enterprise_skill_registrations (
    client_skill_uuid   TEXT NOT NULL,
    company_uuid        TEXT NOT NULL,
    skill_uuid          TEXT NOT NULL,
    version_uuid        TEXT NOT NULL DEFAULT '',
    row_version         INTEGER NOT NULL DEFAULT 1,
    installation_uuid   TEXT NOT NULL DEFAULT '',
    dir_hash            TEXT NOT NULL DEFAULT '',
    content_hash        TEXT NOT NULL DEFAULT '',
    publish_level       TEXT NOT NULL DEFAULT 'private',
    body_access         TEXT NOT NULL DEFAULT 'readable',
    enabled             INTEGER NOT NULL DEFAULT 1,
    skill_name          TEXT NOT NULL DEFAULT '',
    registered_at       INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    last_error_code     TEXT,
    PRIMARY KEY (client_skill_uuid, company_uuid),
    CHECK (publish_level IN ('private', 'department', 'company')),
    CHECK (body_access IN ('readable', 'sealed'))
);
CREATE INDEX IF NOT EXISTS idx_enterprise_skill_registrations_company
ON enterprise_skill_registrations(company_uuid, skill_uuid);

CREATE TABLE IF NOT EXISTS enterprise_skill_inventory_runs (
    company_uuid      TEXT PRIMARY KEY,
    last_reconciled_at INTEGER,
    last_error_code   TEXT,
    updated_at        INTEGER NOT NULL
);
";

/// 旧 keyring 槽名清单在 `runtime_state` 中的键：v42 迁移在 DROP 旧表前把
/// `company_member_script_mapping` / `company_skill_device_key_state` 里能推导出的槽名
/// 存下来，由 `enterprise_skills::legacy_cleanup` 在账号作用域内一次性删除。
pub const RUNTIME_KEY_LEGACY_KEYRING_SLOTS: &str = "enterprise_skill_legacy_keyring_slots";
const LEGACY_DEVICE_KEY_SLOT_PREFIX: &str = "enterprise-device-rsa:";
const LEGACY_MEMBER_KEY_SLOT_PREFIX: &str = "enterprise-member-script-key:";

fn table_exists(conn: &Connection, table: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name=?1",
        [table],
        |row| row.get(0),
    )
}

fn table_has_columns(conn: &Connection, table: &str, columns: &[&str]) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let present: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(columns.iter().all(|c| present.iter().any(|p| p == c)))
}

/// 旧表在 v34–v41 之间形状多次变动；只有列齐全时才推导槽名，缺列视为无可清理项，
/// 不能因此阻断迁移。
fn collect_legacy_keyring_slots(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut slots = Vec::new();
    if table_exists(conn, "company_member_script_mapping")?
        && table_has_columns(
            conn,
            "company_member_script_mapping",
            &["company_uuid", "company_user_uuid"],
        )?
    {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT company_uuid, company_user_uuid FROM company_member_script_mapping",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (company_uuid, company_user_uuid) = row?;
            slots.push(format!(
                "{LEGACY_MEMBER_KEY_SLOT_PREFIX}{company_uuid}:{company_user_uuid}"
            ));
        }
    }
    if table_exists(conn, "company_skill_device_key_state")?
        && table_has_columns(conn, "company_skill_device_key_state", &["device_uuid"])?
    {
        let mut stmt =
            conn.prepare("SELECT DISTINCT device_uuid FROM company_skill_device_key_state")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for row in rows {
            slots.push(format!("{LEGACY_DEVICE_KEY_SLOT_PREFIX}{}", row?));
        }
    }
    Ok(slots)
}

fn stash_legacy_keyring_slots(conn: &Connection, slots: &[String]) -> rusqlite::Result<()> {
    if slots.is_empty() {
        return Ok(());
    }
    let mut merged: Vec<String> = conn
        .query_row(
            "SELECT value FROM runtime_state WHERE key=?1",
            [RUNTIME_KEY_LEGACY_KEYRING_SLOTS],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
        .unwrap_or_default();
    for slot in slots {
        if !merged.contains(slot) {
            merged.push(slot.clone());
        }
    }
    let encoded = serde_json::to_string(&merged)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    conn.execute(
        "INSERT OR REPLACE INTO runtime_state (key, value) VALUES (?1, ?2)",
        [RUNTIME_KEY_LEGACY_KEYRING_SLOTS, encoded.as_str()],
    )?;
    Ok(())
}

/// v42：删除旧企业 Skill 数据面（表 + 索引），建立 marker 架构的三张新表。
pub(crate) fn migrate_v41_to_v42(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    let legacy_slots = collect_legacy_keyring_slots(&transaction)?;
    stash_legacy_keyring_slots(&transaction, &legacy_slots)?;
    for index in LEGACY_ENTERPRISE_SKILL_INDEXES {
        transaction.execute_batch(&format!("DROP INDEX IF EXISTS {index};"))?;
    }
    for table in LEGACY_ENTERPRISE_SKILL_TABLES {
        transaction.execute_batch(&format!("DROP TABLE IF EXISTS {table};"))?;
    }
    transaction.execute_batch(CREATE_V42_TABLES)?;
    write_schema_version(&transaction, ENTERPRISE_SKILL_MARKER_SCHEMA_VERSION)?;
    transaction.commit()
}

/// v43：新增脚本防重放账本与 readable 本地安装事实表；对已在 v43 的库重跑幂等。
pub(crate) fn migrate_v42_to_v43(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(CREATE_V43_TABLES)?;
    write_schema_version(&transaction, ENTERPRISE_SCRIPT_REPLAY_SCHEMA_VERSION)?;
    transaction.commit()
}

/// v44：成员非内置 Skill 向 UB 登记的事实表（阶段 D）；对已在 v44 的库重跑幂等。
pub(crate) fn migrate_v43_to_v44(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(CREATE_V44_TABLES)?;
    write_schema_version(&transaction, ENTERPRISE_SKILL_REGISTRATION_SCHEMA_VERSION)?;
    transaction.commit()
}

/// 旧企业 Skill 迁移步骤（v34、v36–v41）现在只推进版本号：既不建旧表，也不改任何数据。
/// 处在这些版本的历史库随后由 v42 统一清理。
pub(crate) fn migrate_legacy_noop(conn: &Connection, target: u32) -> rusqlite::Result<()> {
    write_schema_version(conn, target)
}
