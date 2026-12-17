//! 工作区 CRUD（供 `commands/workspace` 薄入口调用）。

use super::db::constants::{SD_MARKER_VERSION, WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH};
use super::db::workspace_order::{cap_recent_workspaces, workspace_place_at_segment_top};
use super::db::{
    open_user_db, runtime_get, runtime_set, workspace_get, workspace_list, workspace_rename,
    workspace_set_pinned, workspace_upsert, WorkspaceRow, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
};
use super::workspace_marker::{read_marker, write_marker};
use chrono::Utc;
use rusqlite::params;
use std::path::{Path, PathBuf};
use uuid::Uuid;

// 删除项目（连带范围按 `thread.workspace_uuid` 真源）拆在独立模块，命令层仍从这里引用。
pub use super::workspace_delete_plan::{delete_workspace_records, workspace_delete_plan};

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339()
}

pub fn list_workspaces(user_root: &Path) -> Result<Vec<WorkspaceRow>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let mut rows = workspace_list(&conn).map_err(|e| format!("list: {e}"))?;
    cap_recent_workspaces(&mut rows);
    Ok(rows)
}

/// 登记后没有手动顺序的项目放到所在段最前：段内已有顺序时不至于被最近列表截掉。
fn upsert_registered(conn: &rusqlite::Connection, row: &WorkspaceRow) -> Result<(), String> {
    workspace_upsert(conn, row).map_err(|e| format!("upsert: {e}"))?;
    match row.sort_order {
        Some(_) => Ok(()),
        None => workspace_place_at_segment_top(conn, &row.uuid).map_err(|e| format!("order: {e}")),
    }
}

pub fn set_active_uuid(user_root: &Path, uuid: Option<&str>) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    if let Some(u) = uuid {
        runtime_set(&conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID, u)
            .map_err(|e| format!("set active: {e}"))?;
    } else {
        conn.execute(
            "DELETE FROM runtime_state WHERE key = ?1",
            rusqlite::params![RUNTIME_KEY_ACTIVE_WORKSPACE_UUID],
        )
        .map_err(|e| format!("clear active: {e}"))?;
    }
    Ok(())
}

pub fn register_workspace(
    user_root: &Path,
    path: PathBuf,
    name: Option<String>,
) -> Result<WorkspaceRow, String> {
    if !path.is_dir() {
        return Err(format!("Not a directory: {}", path.display()));
    }
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;

    // 复用已有 `.sd` 标记中的 uuid：重新打开同一目录时保持工作区身份不变，
    // 避免生成新 uuid 导致重复登记并与既有会话绑定脱钩。
    let uuid = match read_marker(&path) {
        Some(marker) if marker.version == SD_MARKER_VERSION && !marker.uuid.is_empty() => {
            marker.uuid
        }
        _ => {
            let new_uuid = Uuid::new_v4().to_string();
            write_marker(&path, &new_uuid)?;
            new_uuid
        }
    };

    let now = now_rfc3339();
    // 已登记的工作区保留 created_at/is_pinned，仅刷新 path 与 last_opened_at（可选改名）。
    let row = match workspace_get(&conn, &uuid).map_err(|e| format!("get: {e}"))? {
        Some(existing) => WorkspaceRow {
            uuid,
            path: path.clone(),
            name: name.unwrap_or(existing.name),
            created_at: existing.created_at,
            last_opened_at: now,
            is_pinned: existing.is_pinned,
            kind: existing.kind,
            ssh_profile_id: existing.ssh_profile_id,
            sort_order: existing.sort_order,
            archived_at: existing.archived_at,
        },
        None => WorkspaceRow {
            uuid,
            path: path.clone(),
            name: name.unwrap_or_else(|| {
                path.file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("project")
                    .to_string()
            }),
            created_at: now.clone(),
            last_opened_at: now,
            is_pinned: false,
            kind: WORKSPACE_KIND_LOCAL.to_string(),
            ssh_profile_id: None,
            sort_order: None,
            archived_at: None,
        },
    };
    upsert_registered(&conn, &row)?;
    Ok(row)
}

/// 登记 SSH 远程工作区行（DB 部分；`.sd` 标记的远端读写由命令层经 SFTP
/// 完成后把 uuid 传入）。`path` 存远端绝对路径；已存在的 uuid 保留
/// created_at / 置顶状态，与本地 `register_workspace` 同口径。
pub fn register_remote_workspace(
    user_root: &Path,
    profile_id: &str,
    remote_path: &str,
    name: Option<String>,
    uuid: String,
) -> Result<WorkspaceRow, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let now = now_rfc3339();
    let fallback_name = || {
        remote_path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("project")
            .to_string()
    };
    let row = match workspace_get(&conn, &uuid).map_err(|e| format!("get: {e}"))? {
        Some(existing) => WorkspaceRow {
            uuid,
            path: PathBuf::from(remote_path),
            name: name.unwrap_or(existing.name),
            created_at: existing.created_at,
            last_opened_at: now,
            is_pinned: existing.is_pinned,
            kind: WORKSPACE_KIND_SSH.to_string(),
            ssh_profile_id: Some(profile_id.to_string()),
            sort_order: existing.sort_order,
            archived_at: existing.archived_at,
        },
        None => WorkspaceRow {
            uuid,
            path: PathBuf::from(remote_path),
            name: name.unwrap_or_else(fallback_name),
            created_at: now.clone(),
            last_opened_at: now,
            is_pinned: false,
            kind: WORKSPACE_KIND_SSH.to_string(),
            ssh_profile_id: Some(profile_id.to_string()),
            sort_order: None,
            archived_at: None,
        },
    };
    upsert_registered(&conn, &row)?;
    Ok(row)
}

pub fn open_workspace_at_path(
    user_root: &Path,
    path: PathBuf,
    name: Option<String>,
) -> Result<WorkspaceRow, String> {
    let row = register_workspace(user_root, path, name)?;
    set_active_uuid(user_root, Some(&row.uuid))?;
    Ok(row)
}

pub fn set_global_mode(user_root: &Path) -> Result<(), String> {
    set_active_uuid(user_root, None)
}

pub fn rename_workspace(user_root: &Path, uuid: &str, name: &str) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    workspace_rename(&conn, uuid, name).map_err(|e| format!("rename: {e}"))
}

pub fn set_workspace_pinned(user_root: &Path, uuid: &str, pinned: bool) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    workspace_set_pinned(&conn, uuid, pinned).map_err(|e| format!("set_pinned: {e}"))?;
    // 换段后旧顺序值在新段里没有意义：放到新段最前。
    workspace_place_at_segment_top(&conn, uuid).map_err(|e| format!("set_pinned.order: {e}"))
}

/// 判定 rusqlite 错误是否为"表不存在"（历史迁移漂移的库缺辅助表时容错）。
pub(super) fn is_missing_table_error(err: &rusqlite::Error) -> bool {
    err.to_string().contains("no such table")
}

/// 执行单表 DELETE；目标表不存在时视为已删（容错），其它错误照常上抛。
pub(super) fn delete_ignore_missing_table(
    conn: &rusqlite::Connection,
    sql: &str,
    param: &str,
) -> Result<(), String> {
    match conn.execute(sql, params![param]) {
        Ok(_) => Ok(()),
        Err(e) if is_missing_table_error(&e) => Ok(()),
        Err(e) => Err(format!("delete: {e}")),
    }
}

pub fn active_workspace_row(user_root: &Path) -> Result<Option<WorkspaceRow>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let uuid = runtime_get(&conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID)
        .map_err(|e| format!("read active: {e}"))?;
    match uuid {
        Some(u) => workspace_get(&conn, &u).map_err(|e| format!("get workspace: {e}")),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::super::db::constants::RECENT_WORKSPACES_MAX;
    use super::*;
    use tempfile::tempdir;

    /// 重新打开同一目录时应复用 `.sd` 中的 uuid，而非生成新 uuid 造成重复登记。
    #[test]
    fn reopen_same_dir_reuses_uuid_from_marker() {
        let user_root = tempdir().unwrap();
        let ws = tempdir().unwrap();

        let first = register_workspace(user_root.path(), ws.path().to_path_buf(), None).unwrap();
        let second = register_workspace(user_root.path(), ws.path().to_path_buf(), None).unwrap();

        assert_eq!(first.uuid, second.uuid, "重开同一目录应复用 uuid");
        let list = list_workspaces(user_root.path()).unwrap();
        assert_eq!(list.len(), 1, "复用 uuid 时不应产生重复工作区");
    }

    /// 重新登记已有工作区时应保留 created_at 与置顶状态，仅刷新 last_opened_at。
    #[test]
    fn reregister_preserves_created_at_and_pin() {
        let user_root = tempdir().unwrap();
        let ws = tempdir().unwrap();

        let first = register_workspace(user_root.path(), ws.path().to_path_buf(), None).unwrap();
        set_workspace_pinned(user_root.path(), &first.uuid, true).unwrap();

        let again = register_workspace(user_root.path(), ws.path().to_path_buf(), None).unwrap();
        assert_eq!(again.created_at, first.created_at, "created_at 应保留");
        assert!(again.is_pinned, "置顶状态应保留");
    }

    /// 远程工作区登记：kind / ssh_profile_id 落库，重复登记复用 created_at。
    #[test]
    fn register_remote_workspace_roundtrip() {
        let user_root = tempdir().unwrap();
        let first = register_remote_workspace(
            user_root.path(),
            "profile-1",
            "/srv/proj",
            None,
            "uuid-r1".into(),
        )
        .unwrap();
        assert_eq!(first.kind, WORKSPACE_KIND_SSH);
        assert_eq!(first.ssh_profile_id.as_deref(), Some("profile-1"));
        assert_eq!(first.name, "proj", "默认名取远端路径末段");

        let again = register_remote_workspace(
            user_root.path(),
            "profile-1",
            "/srv/proj",
            Some("renamed".into()),
            "uuid-r1".into(),
        )
        .unwrap();
        assert_eq!(again.created_at, first.created_at, "created_at 应保留");
        assert_eq!(again.name, "renamed");
        assert_eq!(list_workspaces(user_root.path()).unwrap().len(), 1);
    }

    /// `list_workspaces` 应保留全部置顶项，并把未置顶项补足到 RECENT_WORKSPACES_MAX。
    #[test]
    fn list_workspaces_caps_recent_keeps_pinned() {
        let user_root = tempdir().unwrap();
        let total = RECENT_WORKSPACES_MAX + 5;
        let mut uuids = Vec::new();
        for _ in 0..total {
            // 注册时仅需目录存在；list_workspaces 不校验目录存活，故无需保活。
            let ws = tempdir().unwrap();
            let row = register_workspace(user_root.path(), ws.path().to_path_buf(), None).unwrap();
            uuids.push(row.uuid);
        }
        // 置顶最早登记的一个（排序后本应靠后/被截断），验证置顶项不会被裁掉。
        set_workspace_pinned(user_root.path(), &uuids[0], true).unwrap();

        let list = list_workspaces(user_root.path()).unwrap();
        assert_eq!(list.len(), RECENT_WORKSPACES_MAX, "应截断到上限");
        assert!(
            list.iter().any(|r| r.uuid == uuids[0] && r.is_pinned),
            "置顶项必须保留在列表中"
        );
    }
}
