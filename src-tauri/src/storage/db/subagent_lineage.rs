//! 子代理隐藏线程归属哪条对话（Q-286-6）。删对话连带删子线程（`commands::storage::thread_db`）、
//! 删除确认框的计数（`thread_subagent_child_count`）、删项目时排除子代理线程
//! （`storage::workspace_delete_plan`）都从这里查。
//!
//! 只有用户主动删父对话才连带删子线程；归档、隐藏、清空消息、删项目都不碰子代理线程。
//!
//! 归属有两处来源：
//! - 一次性子代理线程（`subagent-<worker>`）：`thread_create` 带 `parent_thread_id` 时写进
//!   `meta_json.parentThreadId`。
//! - 可复用实例的线程：`subagent_instance.child_thread_id`，按 `parent_thread_id` 查。
//!
//! 只认 `subagent-` 前缀且仍隐藏的线程。旧版本建的一次性子线程没记父对话，这里找不到：
//! 证明不了归属就不删（0.4.7 后台清理也只删能证明父对话已删除的）。

use std::collections::HashSet;

use rusqlite::{params, Connection};

/// 子代理隐藏线程的 id 前缀（与 sidecar `SUBAGENT_THREAD_PREFIX` 同值）。
pub(crate) const SUBAGENT_PREFIX: &str = "subagent-";
/// 父对话 id 在 `meta_json` 里的 JSON 路径。
pub(crate) const PARENT_META_PATH: &str = "$.parentThreadId";
/// 一次删除最多连带这么多条：防坏数据把一次删除拖成长时间占写锁。
const MAX_DESCENDANTS: usize = 5000;

/// `root` 名下的全部子代理隐藏线程（含子线程的子线程），不含 `root` 自己；成环或重复只算一次。
pub(crate) fn descendants(conn: &Connection, root: &str) -> rusqlite::Result<Vec<String>> {
    let mut seen = HashSet::from([root.to_owned()]);
    let mut queue = vec![root.to_owned()];
    let mut found = Vec::new();
    while let Some(parent) = queue.pop() {
        for child in children(conn, &parent)? {
            if found.len() >= MAX_DESCENDANTS {
                tracing::warn!(root, "subagent child cascade capped");
                return Ok(found);
            }
            if seen.insert(child.clone()) {
                queue.push(child.clone());
                found.push(child);
            }
        }
    }
    Ok(found)
}

/// 删项目时去掉子代理隐藏线程：删项目不是用户删父对话，子线程一条不动（留给 0.4.7 的孤儿清理，
/// 它只删能证明父对话已删的）。
pub(crate) fn without_subagent_threads(
    conn: &Connection,
    ids: &[String],
) -> rusqlite::Result<Vec<String>> {
    let mut kept = Vec::with_capacity(ids.len());
    for id in ids {
        if !is_hidden_subagent(conn, id)? {
            kept.push(id.clone());
        }
    }
    Ok(kept)
}

/// 不连带子线程地删父对话之前调用：只经 `subagent_instance` 登记归属的子线程，把父对话也写进
/// `meta_json`。实例行会随父对话级联删掉，写进去以后仍能证明「父对话已删」；已记了父对话的不改。
pub(crate) fn stamp_instance_parents(
    conn: &Connection,
    parents: &[String],
) -> rusqlite::Result<()> {
    let pattern = format!("{SUBAGENT_PREFIX}%");
    for parent in parents {
        let stamped = conn.execute(
            "UPDATE thread SET meta_json = json_set(
                    CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?2, ?1)
              WHERE is_hidden = 1 AND id LIKE ?3
                AND id IN (SELECT child_thread_id FROM subagent_instance WHERE parent_thread_id = ?1)
                AND (NOT json_valid(meta_json) OR json_extract(meta_json, ?2) IS NULL)",
            params![parent, PARENT_META_PATH, pattern],
        );
        match stamped {
            Ok(_) => {}
            Err(error) if error.to_string().contains("no such table") => return Ok(()),
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// 是不是子代理隐藏线程（`subagent-` 前缀且隐藏）。
fn is_hidden_subagent(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    if !id.starts_with(SUBAGENT_PREFIX) {
        return Ok(false);
    }
    conn.query_row(
        "SELECT COUNT(*) FROM thread WHERE id = ?1 AND is_hidden = 1",
        [id],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
}

/// `parent` 直接名下的子代理隐藏线程。
fn children(conn: &Connection, parent: &str) -> rusqlite::Result<Vec<String>> {
    let pattern = format!("{SUBAGENT_PREFIX}%");
    let mut ids = collect(
        conn,
        "SELECT id FROM thread
          WHERE is_hidden = 1 AND id LIKE ?2
            AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, ?3) END = ?1",
        params![parent, pattern, PARENT_META_PATH],
    )?;
    let instances = collect(
        conn,
        "SELECT s.child_thread_id FROM subagent_instance s
           JOIN thread t ON t.id = s.child_thread_id
          WHERE s.parent_thread_id = ?1 AND t.is_hidden = 1 AND t.id LIKE ?2",
        params![parent, pattern],
    );
    match instances {
        Ok(more) => ids.extend(more),
        Err(error) if !error.to_string().contains("no such table") => return Err(error),
        Err(_) => {}
    }
    Ok(ids)
}

fn collect(
    conn: &Connection,
    sql: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(args, |row| row.get::<_, String>(0))?;
    rows.collect()
}
