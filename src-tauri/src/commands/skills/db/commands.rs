use super::{codes, list_skills, open_skill_conn, SkillRow};
use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
use crate::storage::db::busy::immediate_with_retry;
use rusqlite::params;
use std::path::Path;
#[cfg(feature = "gui")]
use tauri::State;

/// 把命令内任意失败归一到
/// `SerializableError { code: SKILL_DB_OP_FAILED, message: "<op>: <e>" }`。
fn op_err<E: std::fmt::Display>(op: &'static str, e: E) -> SerializableError {
    SerializableError::new(codes::OP_FAILED, format!("{op}: {e}"))
}

/// 列出本地 skill 注册表里的全部条目，按"内置优先 + 名字字典序"排序。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_db_list(state: State<'_, AppState>) -> CommandResult<Vec<SkillRow>> {
    skill_db_list_inner(&state).await
}

/// [`skill_db_list`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn skill_db_list_inner(state: &AppState) -> CommandResult<Vec<SkillRow>> {
    const OP: &str = "skill_db_list";
    let user_root = state.user_root();
    let mut skills = list_skills(&user_root).map_err(|e| op_err(OP, e))?;
    crate::security::skill_install::carrier::attach_carriers(&user_root, &mut skills);
    skills.sort_by(|a, b| b.is_builtin.cmp(&a.is_builtin).then(a.name.cmp(&b.name)));
    Ok(skills)
}

/// 打开 / 关闭指定 skill 的 `enabled` 标记。目标 `name` 不存在时返回
/// `SKILL_DB_OP_FAILED`（`message` 携带"Skill '<name>' not found"，见模块
/// 顶部"技能不存在"节）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_db_toggle(
    state: State<'_, AppState>,
    name: String,
    enabled: bool,
) -> CommandResult<()> {
    // 主体在 `toggle_core`（终端桥 `skill.set_enabled` 共用）。
    crate::commands::skills::toggle_core::toggle_db(&state, &name, enabled)
}

/// 为指定 skill 累加一次使用计数，并刷新 `last_used_at`。目标 `name` 不
/// 存在时静默成功（不创建行）——由 agent 调用链负责保证调用前已持有合法
/// skill 记录。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_db_record_usage(state: State<'_, AppState>, name: String) -> CommandResult<()> {
    const OP: &str = "skill_db_record_usage";
    let user_root = state.user_root();
    run_blocking(OP, move || record_usage_batch(&user_root, &[name])).await
}

/// 一轮里用到的多个 skill 一次记账：单个 IMMEDIATE 短事务 + BUSY 退避，
/// 取代前端逐个 `skill_db_record_usage`（N 个连接、N 次提交）。重复名字各计一次；
/// 不存在的名字静默跳过（与单条命令一致）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_db_record_usage_batch(
    state: State<'_, AppState>,
    names: Vec<String>,
) -> CommandResult<()> {
    const OP: &str = "skill_db_record_usage_batch";
    if names.is_empty() {
        return Ok(());
    }
    let user_root = state.user_root();
    run_blocking(OP, move || record_usage_batch(&user_root, &names)).await
}

/// 记账写入（同步；BUSY 退避会休眠线程，只在阻塞线程里调）。
pub(super) fn record_usage_batch(user_root: &Path, names: &[String]) -> Result<(), String> {
    let now = chrono::Utc::now().timestamp_millis();
    let conn = open_skill_conn(user_root)?;
    immediate_with_retry(&conn, |tx| {
        let mut stmt = tx.prepare_cached(
            "UPDATE skill_registry SET use_count = use_count + 1, last_used_at = ?2 WHERE name = ?1",
        )?;
        for name in names {
            stmt.execute(params![name, now])?;
        }
        Ok(())
    })
    .map_err(|e| format!("record usage: {e}"))
}

async fn run_blocking(
    op: &'static str,
    job: impl FnOnce() -> Result<(), String> + Send + 'static,
) -> CommandResult<()> {
    tokio::task::spawn_blocking(job)
        .await
        .map_err(|e| op_err(op, e))?
        .map_err(|e| op_err(op, e))
}

/// 设置指定 skill 的用户自定义显示名（`custom_name`），并刷新 `updated_at`。
///
/// 传入空串等价于"清除自定义名"，前端随后回退到原 `name` 显示。目标 `name`
/// 不存在时返回 `SKILL_DB_OP_FAILED`（`message` 携带 "Skill '<name>' not
/// found"），与 `skill_db_toggle` 的"不存在即失败"纪律一致。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_db_set_custom_name(
    state: State<'_, AppState>,
    name: String,
    custom_name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "skill_db_set_custom_name";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    let now = chrono::Utc::now().timestamp_millis();
    let result: Result<(), String> = (|| {
        let conn = open_skill_conn(&state.user_root())?;
        let n = conn
            .execute(
                "UPDATE skill_registry SET custom_name = ?2, updated_at = ?3 WHERE name = ?1",
                params![name, custom_name.trim(), now],
            )
            .map_err(|e| format!("set custom_name: {e}"))?;
        if n == 0 {
            return Err(format!("Skill '{}' not found", name));
        }
        Ok(())
    })();
    result.map_err(|e| op_err(OP, e))
}
