//! sidecar 全量拉取后的过期行清理（从 `store.rs` 拆出）。
//!
//! 读快照、判断目录是否还在（文件 IO）都在事务外完成；真正的写入只包含"有变化"的行，
//! 按 [`STALE_WRITE_BATCH_SIZE`] 分批、每批一个 IMMEDIATE 短事务 + BUSY 退避，
//! 不再像旧实现那样逐行自动提交、也不会每轮同步都给未变化的行刷一次 `updated_at`。

use super::store::open_skill_conn;
use crate::storage::db::busy::immediate_with_retry;
use rusqlite::params;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// sidecar 没列出、但目录里仍有 `SKILL.md` 的行，`sync_error` 缺省填这个原因
/// （sidecar 带回具体 diagnostics 时用具体原因覆盖）。
pub const SYNC_ERROR_NOT_DISCOVERED: &str = "SKILL_MD_NOT_DISCOVERED";

/// 清理写入每批最多处理的行数：一批一个短事务，避免一次全量清理长时间占写锁。
pub(super) const STALE_WRITE_BATCH_SIZE: usize = 32;

/// 受 sidecar live 视图管理的来源；marketplace / thirdparty 永不在此路径删除。
const MANAGED_SOURCES_SQL: &str = "('agent', 'local', 'builtin', 'upload', 'plugin')";

enum StaleAction {
    Mark { name: String, reason: String },
    Delete { name: String },
}

/// 清理受 sidecar live 视图管理、但已不在注册表里的过期条目。
///
/// 对应原 Python 侧 `sync_registry_to_skills_json` 的 stale 清理语义：
/// marketplace / thirdparty 条目**永不**在此路径删除（它们的生命周期由
/// `skill_sync_now` / `skill_marketplace_uninstall` / 第三方通道管理）。
/// 历史 `local` 一并纳入清理集（语义等同 `agent`）。
///
/// **只有目录真的不存在了才删行。** 目录仍在（含 `SKILL.md`）却不在 sidecar 列表里，
/// 几乎都是 frontmatter 改坏被 `discover_skills` 静默跳过；此时删行会丢掉本地 `uuid`，
/// 企业清单对账随即把它当作"原件已删"。这类行只写 `sync_error`（缺省
/// [`SYNC_ERROR_NOT_DISCOVERED`]，`diagnostics` 里有具体原因则用具体原因），
/// `uuid` / `enabled` / 自定义名原样保留；恢复后由 `upsert_skill` 清空。返回删除条数。
///
/// 生产路径（`sidecar_pull`）走带诊断的 [`remove_stale_sidecar_rows_with_diagnostics`]；
/// 这个无诊断入口留给测试与未来无 sidecar 诊断的调用方。
#[cfg_attr(not(test), allow(dead_code))]
pub fn remove_stale_sidecar_rows(
    user_root: &Path,
    keep_names: &HashSet<String>,
) -> Result<u32, String> {
    remove_stale_sidecar_rows_with_diagnostics(user_root, keep_names, &Default::default())
}

/// 同 [`remove_stale_sidecar_rows`]；`diagnostics` 为 sidecar 回报的 `目录 → 解析失败原因`
/// （目录按 `SKILL.md` 所在目录的绝对路径匹配 `source_path`）。
pub fn remove_stale_sidecar_rows_with_diagnostics(
    user_root: &Path,
    keep_names: &HashSet<String>,
    diagnostics: &HashMap<String, String>,
) -> Result<u32, String> {
    let conn = open_skill_conn(user_root)?;
    let rows = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT name, source_path, sync_error FROM skill_registry \
                 WHERE source IN {MANAGED_SOURCES_SQL}"
            ))
            .map_err(|e| format!("prepare stale: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("query stale: {e}"))?
            .collect::<rusqlite::Result<Vec<(String, String, String)>>>()
            .map_err(|e| format!("read stale: {e}"));
        rows?
    };
    let actions = plan_stale_actions(rows, keep_names, diagnostics);
    let removed = actions
        .iter()
        .filter(|action| matches!(action, StaleAction::Delete { .. }))
        .count() as u32;
    let now = chrono::Utc::now().timestamp_millis();
    for batch in actions.chunks(STALE_WRITE_BATCH_SIZE) {
        immediate_with_retry(&conn, |tx| {
            for action in batch {
                match action {
                    // 不动 `enabled`：那是用户开关，恢复后 `upsert_skill` 会沿用它；不可用态由
                    // `sync_error` 单独表达（sidecar 本来也没加载这条）。
                    StaleAction::Mark { name, reason } => tx.execute(
                        "UPDATE skill_registry SET sync_error = ?2, updated_at = ?3 \
                         WHERE name = ?1 AND sync_error != ?2",
                        params![name, reason, now],
                    )?,
                    StaleAction::Delete { name } => tx.execute(
                        &format!(
                            "DELETE FROM skill_registry WHERE name = ?1 \
                             AND source IN {MANAGED_SOURCES_SQL}"
                        ),
                        params![name],
                    )?,
                };
            }
            Ok(())
        })
        .map_err(|e| format!("apply stale cleanup: {e}"))?;
    }
    Ok(removed)
}

/// 事务外完成的判定（含目录存在性检查）：只产出真正需要写的行。
fn plan_stale_actions(
    rows: Vec<(String, String, String)>,
    keep_names: &HashSet<String>,
    diagnostics: &HashMap<String, String>,
) -> Vec<StaleAction> {
    let mut actions = Vec::new();
    for (name, source_path, current_error) in rows {
        if keep_names.contains(&name) {
            continue;
        }
        let still_on_disk =
            !source_path.trim().is_empty() && Path::new(&source_path).join("SKILL.md").is_file();
        if !still_on_disk {
            actions.push(StaleAction::Delete { name });
            continue;
        }
        let reason = lookup_diagnostic(diagnostics, &source_path)
            .unwrap_or(SYNC_ERROR_NOT_DISCOVERED)
            .to_string();
        if reason != current_error {
            actions.push(StaleAction::Mark { name, reason });
        }
    }
    actions
}

/// 按目录路径（容忍分隔符 / 末尾斜杠差异）查 sidecar 诊断。
fn lookup_diagnostic<'a>(
    diagnostics: &'a HashMap<String, String>,
    source_path: &str,
) -> Option<&'a str> {
    if diagnostics.is_empty() {
        return None;
    }
    let normalize = |value: &str| value.replace('\\', "/").trim_end_matches('/').to_string();
    let wanted = normalize(source_path);
    let canonical = std::fs::canonicalize(source_path)
        .ok()
        .map(|path| normalize(&path.to_string_lossy()));
    diagnostics.iter().find_map(|(dir, reason)| {
        let dir_norm = normalize(dir);
        let dir_canonical = std::fs::canonicalize(dir)
            .ok()
            .map(|path| normalize(&path.to_string_lossy()));
        let hit = dir_norm == wanted
            || canonical.as_deref() == Some(dir_norm.as_str())
            || (dir_canonical.is_some() && dir_canonical == canonical);
        hit.then_some(reason.as_str())
    })
}
