//! 子代理隐藏线程归属哪条对话：建线程时记下父对话（[`mark_hidden_child`]），删父对话时连带删掉。
//! 归属的查询（两处来源、只认 `subagent-` 前缀且仍隐藏的线程）在
//! `storage::db::subagent_lineage`，删项目时也用它。

use rusqlite::{params, Connection};

pub(super) use crate::storage::db::subagent_lineage::descendants;
use crate::storage::db::subagent_lineage::{PARENT_META_PATH, SUBAGENT_PREFIX};

/// `thread_create` 刚建好行之后调用：`hidden == Some(true)` 时设隐藏位；是子代理线程且给了别的对话作父对话时，
/// 把父对话记进 `meta_json`（只改这一个键，其余键保留）。
pub(in crate::commands::storage) fn mark_hidden_child(
    conn: &Connection,
    id: &str,
    hidden: Option<bool>,
    parent: Option<&str>,
) -> rusqlite::Result<()> {
    if hidden != Some(true) {
        return Ok(());
    }
    super::super::set_thread_hidden(conn, id, true)?;
    let Some(parent) = parent.filter(|parent| !parent.is_empty() && *parent != id) else {
        return Ok(());
    };
    if !id.starts_with(SUBAGENT_PREFIX) {
        return Ok(());
    }
    conn.execute(
        "UPDATE thread SET meta_json = json_set(
            CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?3, ?2)
         WHERE id = ?1",
        params![id, parent, PARENT_META_PATH],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "subagent_children_tests.rs"]
mod tests;
