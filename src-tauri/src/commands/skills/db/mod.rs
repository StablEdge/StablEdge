//! Skill 本地注册表（`skill_db_*`）域命令 + SQLite `skill_registry` 读写 helper。
//!
//! 5 条 IPC（保留原对外路径与语义）：
//!
//! - [`skill_db_list`] / [`skill_db_toggle`] / [`skill_db_record_usage`] /
//!   [`skill_db_record_usage_batch`] / [`skill_db_set_custom_name`]。
//!
//! 本域错误统一走 [`codes::OP_FAILED`] = `"SKILL_DB_OP_FAILED"`，与
//! `src/platform/errorCodes.ts` 同名常量一一对齐；`message` 形如
//! `"<op>: <e>"` 便于日志定位。
//!
//! **存储真源（v10 起）**：`{user_root}/user.db` 的 `skill_registry` 表
//! （schema 见 `storage::db::user_schema::sql::MIGRATE_V9_TO_V10`），列集与
//! [`SkillRow`] 33 字段一一对齐，`name` 为业务主键。历史
//! `{user_root}/skills.json` 在 [`open_skill_conn`] 首次打开时做**一次性
//! 幂等导入**（`INSERT OR IGNORE`，DB 已有同名行时不覆盖），成功后归档为
//! `skills.json.migrated` 并清掉 `skills.json.lock`——`skill_db` 命名从此
//! 名实相符。
//!
//! `upsert_skill` / `list_skills` / `delete_skill_by_uid` /
//! `remove_marketplace_orphans` / `remove_stale_sidecar_rows` 是 `pub fn`，
//! 被 [`super::sync`] / [`super::marketplace`] / [`super::sidecar_pull`]
//! 跨子模块复用；`Result<_, String>` 签名保留——它们是内部 helper，不是
//! IPC 边界，调用方在命令体里再用 `op_err` 转译。
//!
//! wire shape（`SkillRow` 字段顺序、
//! `#[serde(default)]` 默认值）与 JSON 时代完全一致，前端契约零变化。

mod commands;
mod legacy_import;
mod merge;
mod stale;
mod store;
mod types;
mod upsert;

/// `skill_db` 域的 `SerializableError.code` 常量。
///
/// 与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.SKILL_DB_*` 必须一一对齐。
pub mod codes {
    /// 所有 skill 本地注册表 operational 失败（DB 打开 / SQL 执行 /
    /// "技能不存在"）的统一失败 code。
    ///
    /// `message` 字段形如 `"<op>: <e>"`，其中 `<op>` 是命令名（= 函数名），
    /// 便于日志定位具体失败路径。
    pub const OP_FAILED: &str = "SKILL_DB_OP_FAILED";
}

// 通配仅用于透传属性宏生成的隐藏符号，保证 lib/codegen 的旧路径继续可用。
#[allow(unused_imports)]
pub use commands::*;
#[allow(unused_imports)]
pub use stale::{
    remove_stale_sidecar_rows, remove_stale_sidecar_rows_with_diagnostics,
    SYNC_ERROR_NOT_DISCOVERED,
};
#[allow(unused_imports)]
pub use store::{
    delete_skill_by_name, delete_skill_by_uid, find_skill_by_name, list_skills, open_skill_conn,
    remove_marketplace_orphans, set_skill_source,
};
#[allow(unused_imports)]
pub use types::SkillRow;
#[allow(unused_imports)]
pub use upsert::{
    compute_dir_hash, upsert_skill, upsert_skill_on, upsert_skill_outcome, UpsertOutcome,
};
pub(crate) use upsert::{dir_hash_rel, update_dir_hash_stream};

#[cfg(test)]
mod tests;
