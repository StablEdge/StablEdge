//! 删除一条对话在 user.db 里的全部行：辅助表缺失时容错，核心 `thread` 行一定清除。
//! 只有用户主动删对话（调用方显式传 `cascade_subagents = true`）走 [`delete_thread_with_children`]，
//! 连带删它的子代理隐藏线程（见 [`subagent_children`]）；其余删除默认只删这一条（Q-286-6）。

use rusqlite::Connection;

#[path = "subagent_children.rs"]
mod subagent_children;
pub(in crate::commands::storage) use subagent_children::mark_hidden_child;

/// 只删这一条，不碰子代理线程：建对话、Fork、转正失败时回滚刚建的行等内部清理用。
pub(in crate::commands::storage) fn delete_thread(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<()> {
    delete_one(conn, id)
}

/// 用户删对话：连同属于它的子代理隐藏线程一起删；返回连带删掉的子线程 id，调用方据此清它们的
/// 磁盘目录。子线程要在父对话之前查出：删父对话会级联删掉 `subagent_instance` 里的归属行。
pub(in crate::commands::storage) fn delete_thread_with_children(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Vec<String>> {
    let children = subagent_children::descendants(conn, id)?;
    for child in &children {
        delete_one(conn, child)?;
    }
    delete_one(conn, id)?;
    Ok(children)
}

/// 删除入口的分派：`cascade_subagents` 只有用户主动删的入口传 true（侧栏删除、归档彻底删除、
/// 终端版与手机随行的删除），其余自动删除一律 false；返回连带删掉的子线程 id。
/// 不连带时子线程留着：先把只经实例行登记的父对话写进子线程 meta（实例行会随父对话级联删掉），
/// 0.4.7 孤儿清理据此证明「父对话已删」。
pub(in crate::commands::storage) fn delete_thread_rows(
    conn: &Connection,
    id: &str,
    cascade_subagents: bool,
) -> rusqlite::Result<Vec<String>> {
    if cascade_subagents {
        return delete_thread_with_children(conn, id);
    }
    crate::storage::db::subagent_lineage::stamp_instance_parents(conn, &[id.to_owned()])?;
    delete_one(conn, id).map(|()| Vec::new())
}

fn delete_one(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    // 辅助表（segment / thread_backup / workspace_thread）在历史迁移漂移的库里
    // 可能缺失；删除时对"表不存在"容错，保证核心 `thread` 行一定被清除，
    // 避免辅助表缺失把整次删除拖成失败（此前删除吞错，缺失被掩盖成"假删除"）。
    crate::storage::db::thread_content::delete(conn, id)?;
    delete_ignore_missing_table(conn, "DELETE FROM thread_backup WHERE thread_id = ?1", id)?;
    delete_ignore_missing_table(
        conn,
        "DELETE FROM workspace_thread WHERE thread_id = ?1",
        id,
    )?;
    delete_ignore_missing_table(
        conn,
        "DELETE FROM thread_context_cycle WHERE thread_id = ?1",
        id,
    )?;
    delete_ignore_missing_table(
        conn,
        "DELETE FROM thread_turn_interrupt WHERE thread_id = ?1",
        id,
    )?;
    // 沙箱槽位不属于对话，不删行：它 held 的槽位回到空闲。
    match crate::storage::db::subagent_sandbox::release_thread(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::storage::db::subagent_idle::delete_thread(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::storage::db::peer_message::delete_thread(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::storage::db::thread_memory::delete_thread(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::thread_link::service::on_thread_deleted(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::storage::db::thread_error_notice::delete_thread(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::storage::db::thread_outbox::delete_thread(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::thread_question::service::on_thread_deleted(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    match crate::task_sched::thread::cascade::on_thread_deleted(conn, id) {
        Err(e) if !is_missing_table_error(&e) => return Err(e),
        _ => {}
    }
    // 侧栏分组归属：表不存在时自己跳过（见 `folders_core::purge`）。
    crate::folders_core::purge_thread(conn, id)?;
    crate::recall::conversation::delete_thread_index(conn, id)?;
    conn.execute("DELETE FROM thread WHERE id = ?1", [id])?;
    Ok(())
}

/// 执行单表 DELETE；目标表不存在时视为已删（返回 Ok），其它错误照常上抛。
fn delete_ignore_missing_table(conn: &Connection, sql: &str, id: &str) -> rusqlite::Result<()> {
    match conn.execute(sql, [id]) {
        Ok(_) => Ok(()),
        Err(e) if is_missing_table_error(&e) => Ok(()),
        Err(e) => Err(e),
    }
}

/// 判定 rusqlite 错误是否为"表不存在"（SQLite: `no such table`）。
fn is_missing_table_error(err: &rusqlite::Error) -> bool {
    err.to_string().contains("no such table")
}
