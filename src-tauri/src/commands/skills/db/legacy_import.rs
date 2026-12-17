use super::store::{next_skill_id, write_skill_row};
use super::SkillRow;
use rusqlite::Connection;
use std::path::Path;

/// 历史 `{user_root}/skills.json` 的一次性幂等导入。
///
/// - 文件不存在 → no-op（正常稳态）。
/// - 解析成功 → 逐行 `INSERT OR IGNORE`（DB 已有同名行时不覆盖——DB 是新
///   真源，不能被旧 JSON 快照回滚）；缺 `id` / `uuid` / `created_at` 的旧行
///   在导入时按现行分配纪律补齐。随后把文件归档为 `skills.json.migrated`、
///   清掉 `skills.json.lock`。
/// - 解析失败 → 归档为 `skills.json.corrupt` 留证据，不阻塞 DB 使用。
///
/// 全程 best-effort：任何失败只 `tracing::warn!`，不让"旧文件处理"拖垮
/// 现行命令；归档失败时下次打开会重试（`INSERT OR IGNORE` 保证幂等）。
pub(super) fn import_legacy_skills_json(conn: &Connection, user_root: &Path) {
    let json_path = user_root.join("skills.json");
    if !json_path.exists() {
        return;
    }
    let raw = match std::fs::read_to_string(&json_path) {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("skill_registry: 读取遗留 skills.json 失败，跳过导入: {e}");
            return;
        }
    };
    match serde_json::from_str::<Vec<SkillRow>>(&raw) {
        Ok(rows) => {
            let now = chrono::Utc::now().timestamp_millis();
            let mut imported = 0usize;
            for mut row in rows {
                if row.name.is_empty() {
                    continue;
                }
                if row.id <= 0 {
                    row.id = match next_skill_id(conn) {
                        Ok(id) => id,
                        Err(e) => {
                            tracing::warn!("skill_registry: 导入分配 id 失败: {e}");
                            continue;
                        }
                    };
                }
                if row.uuid.is_empty() {
                    row.uuid = uuid::Uuid::new_v4().to_string();
                }
                if row.created_at <= 0 {
                    row.created_at = now;
                }
                if row.updated_at <= 0 {
                    row.updated_at = now;
                }
                match write_skill_row(conn, &row, true) {
                    Ok(n) => imported += n,
                    Err(e) => {
                        tracing::warn!("skill_registry: 导入 '{}' 失败: {e}", row.name);
                    }
                }
            }
            tracing::info!(
                "skill_registry: 遗留 skills.json 导入完成（{imported} 行新增），归档为 skills.json.migrated"
            );
            archive_legacy_file(&json_path, "skills.json.migrated", user_root);
        }
        Err(e) => {
            tracing::warn!(
                "skill_registry: 遗留 skills.json 解析失败，归档为 skills.json.corrupt: {e}"
            );
            archive_legacy_file(&json_path, "skills.json.corrupt", user_root);
        }
    }
    let lock_path = user_root.join("skills.json.lock");
    if lock_path.exists() {
        let _ = std::fs::remove_file(&lock_path);
    }
}

fn archive_legacy_file(json_path: &Path, archive_name: &str, user_root: &Path) {
    let target = user_root.join(archive_name);
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    if let Err(e) = std::fs::rename(json_path, &target) {
        tracing::warn!(
            "skill_registry: 归档 {} → {archive_name} 失败（下次打开重试）: {e}",
            json_path.display()
        );
    }
}
