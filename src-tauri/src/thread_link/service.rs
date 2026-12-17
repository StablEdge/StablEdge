//! 主从对话规则：不能连自己、只有一层、每组上限、改挂、升主、排序，以及列表组装。
//!
//! 写操作都在一个事务里先校验再改，返回 [`Applied`]：命令层提交后据 `changed_masters`
//! 广播 `thread_link_changed`。对话删除、改归属项目的级联由存储命令直接调用
//! [`on_thread_deleted`] / [`on_workspace_changed`]，它们自己发事件。

use rusqlite::Connection;

use super::codes;
use super::constants::THREAD_LINK_MAX_SLAVES;
use super::types::{
    Applied, ThreadLinkChangedPayload, ThreadLinkError, ThreadLinkGroup, ThreadLinkSlave,
};
use crate::storage::db::thread_link::{self as store, LinkedRow, NewLink, ThreadPresence};

type LinkResult<T> = Result<T, ThreadLinkError>;

/// 对话必须存在且不是隐藏对话（子代理等不在左栏出现，不能参与分组）。
fn visible(conn: &Connection, thread_id: &str) -> LinkResult<ThreadPresence> {
    match store::thread_presence(conn, thread_id)? {
        Some(presence) if !presence.hidden => Ok(presence),
        _ => Err(ThreadLinkError::new(
            codes::THREAD_LINK_NOT_FOUND,
            format!("conversation {thread_id} does not exist or is hidden"),
        )),
    }
}

fn slave_view(row: LinkedRow) -> ThreadLinkSlave {
    let link = row.link;
    ThreadLinkSlave {
        thread_id: link.slave_thread_id,
        workspace_uuid: row.slave_workspace_uuid,
        sort_order: link.sort_order,
        created_at_ms: link.created_at_ms,
        cross_workspace: link.cross_workspace,
        report_state: link.report_state,
        report_seq: link.report_seq,
        report_at_ms: link.report_at_ms,
    }
}

/// 把按主对话排好序的行折成组，组顺序沿用行顺序。
fn fold_groups(rows: Vec<LinkedRow>) -> Vec<ThreadLinkGroup> {
    let mut groups: Vec<ThreadLinkGroup> = Vec::new();
    for row in rows {
        let same_master = groups
            .last()
            .is_some_and(|group| group.master_thread_id == row.link.master_thread_id);
        if !same_master {
            groups.push(ThreadLinkGroup {
                master_thread_id: row.link.master_thread_id.clone(),
                master_workspace_uuid: row.master_workspace_uuid.clone(),
                cross_workspace: false,
                slaves: Vec::new(),
            });
        }
        if let Some(group) = groups.last_mut() {
            group.cross_workspace |= row.link.cross_workspace;
            group.slaves.push(slave_view(row));
        }
    }
    groups
}

/// 一个主对话的组；名下已没有从对话时返回空组（`slaves` 为空）。
fn group_of(conn: &Connection, master_thread_id: &str) -> LinkResult<ThreadLinkGroup> {
    if let Some(group) = fold_groups(store::list(conn, Some(master_thread_id))?).pop() {
        return Ok(group);
    }
    let presence = store::thread_presence(conn, master_thread_id)?;
    Ok(ThreadLinkGroup {
        master_thread_id: master_thread_id.to_owned(),
        master_workspace_uuid: presence.and_then(|p| p.workspace_uuid),
        cross_workspace: false,
        slaves: Vec::new(),
    })
}

fn push_unique(masters: &mut Vec<String>, master_thread_id: &str) {
    if !masters.iter().any(|known| known == master_thread_id) {
        masters.push(master_thread_id.to_owned());
    }
}

/// 全部组，左栏一次拉取。
pub fn list_groups(conn: &Connection) -> LinkResult<Vec<ThreadLinkGroup>> {
    Ok(fold_groups(store::list(conn, None)?))
}

/// 把 `slave` 挂到 `master` 下；`slave` 已挂在别处时改挂，排到新主对话末尾。
/// 已挂在同一主对话下时原样返回，不占名额、不发事件。
pub fn set(
    conn: &Connection,
    slave_thread_id: &str,
    master_thread_id: &str,
    now_ms: i64,
) -> LinkResult<Applied<ThreadLinkGroup>> {
    if slave_thread_id == master_thread_id {
        return Err(ThreadLinkError::new(
            codes::THREAD_LINK_SELF,
            "a conversation cannot be its own sub-conversation",
        ));
    }
    let tx = conn.unchecked_transaction()?;
    let slave = visible(&tx, slave_thread_id)?;
    let master = visible(&tx, master_thread_id)?;
    if store::get(&tx, master_thread_id)?.is_some()
        || !store::slave_ids(&tx, slave_thread_id)?.is_empty()
    {
        return Err(ThreadLinkError::new(
            codes::THREAD_LINK_DEPTH,
            "sub-conversations only go one level deep",
        ));
    }
    let previous = store::get(&tx, slave_thread_id)?;
    if previous
        .as_ref()
        .is_some_and(|row| row.master_thread_id == master_thread_id)
    {
        let value = group_of(&tx, master_thread_id)?;
        return Ok(Applied {
            value,
            changed_masters: Vec::new(),
        });
    }
    if store::slave_ids(&tx, master_thread_id)?.len() >= THREAD_LINK_MAX_SLAVES {
        return Err(ThreadLinkError::new(
            codes::THREAD_LINK_LIMIT,
            format!("a conversation holds at most {THREAD_LINK_MAX_SLAVES} sub-conversations"),
        ));
    }
    let sort_order = store::max_sort_order(&tx, master_thread_id)?.map_or(0, |max| max + 1);
    store::upsert(
        &tx,
        &NewLink {
            slave_thread_id,
            master_thread_id,
            sort_order,
            created_at_ms: now_ms,
            cross_workspace: store::is_cross_workspace(
                slave.workspace_uuid.as_deref(),
                master.workspace_uuid.as_deref(),
            ),
        },
    )?;
    let value = group_of(&tx, master_thread_id)?;
    tx.commit()?;
    let mut changed_masters = vec![master_thread_id.to_owned()];
    if let Some(row) = previous {
        push_unique(&mut changed_masters, &row.master_thread_id);
    }
    Ok(Applied {
        value,
        changed_masters,
    })
}

/// 解除一个从对话；本来就不是从对话时什么也不做（多窗口重复点击不报错）。
pub fn remove(conn: &Connection, slave_thread_id: &str) -> LinkResult<Applied<()>> {
    let tx = conn.unchecked_transaction()?;
    let previous = store::get(&tx, slave_thread_id)?;
    store::delete_slave(&tx, slave_thread_id)?;
    tx.commit()?;
    Ok(Applied {
        value: (),
        changed_masters: previous
            .map(|row| row.master_thread_id)
            .into_iter()
            .collect(),
    })
}

/// 解散一个主对话的整组。
pub fn remove_all(conn: &Connection, master_thread_id: &str) -> LinkResult<Applied<()>> {
    let removed = store::delete_master(conn, master_thread_id)?;
    let changed_masters = if removed > 0 {
        vec![master_thread_id.to_owned()]
    } else {
        Vec::new()
    };
    Ok(Applied {
        value: (),
        changed_masters,
    })
}

/// 从对话升为主对话：原主对话排第一个从对话，其余从对话按原顺序跟过来。
pub fn promote(
    conn: &Connection,
    slave_thread_id: &str,
    now_ms: i64,
) -> LinkResult<Applied<ThreadLinkGroup>> {
    let tx = conn.unchecked_transaction()?;
    let Some(row) = store::get(&tx, slave_thread_id)? else {
        return Err(ThreadLinkError::new(
            codes::THREAD_LINK_STATE_CONFLICT,
            format!("conversation {slave_thread_id} is no longer a sub-conversation"),
        ));
    };
    let new_master = visible(&tx, slave_thread_id)?;
    let old_master_id = row.master_thread_id;
    let old_master = visible(&tx, &old_master_id)?;
    let new_ws = new_master.workspace_uuid.as_deref();
    let siblings: Vec<String> = store::slave_ids(&tx, &old_master_id)?
        .into_iter()
        .filter(|id| id != slave_thread_id)
        .collect();
    store::delete_slave(&tx, slave_thread_id)?;
    store::upsert(
        &tx,
        &NewLink {
            slave_thread_id: &old_master_id,
            master_thread_id: slave_thread_id,
            sort_order: 0,
            created_at_ms: now_ms,
            cross_workspace: store::is_cross_workspace(
                old_master.workspace_uuid.as_deref(),
                new_ws,
            ),
        },
    )?;
    for (index, sibling) in siblings.iter().enumerate() {
        let sibling_ws = store::thread_presence(&tx, sibling)?.and_then(|p| p.workspace_uuid);
        let sort_order = i64::try_from(index + 1).unwrap_or(i64::MAX);
        let cross = store::is_cross_workspace(sibling_ws.as_deref(), new_ws);
        store::reparent(&tx, sibling, slave_thread_id, sort_order, cross)?;
    }
    let value = group_of(&tx, slave_thread_id)?;
    tx.commit()?;
    Ok(Applied {
        value,
        changed_masters: vec![old_master_id, slave_thread_id.to_owned()],
    })
}

/// 按 `slave_thread_ids` 的顺序重排；集合必须与现有从对话完全一致，否则说明别处改过。
pub fn reorder(
    conn: &Connection,
    master_thread_id: &str,
    slave_thread_ids: &[String],
) -> LinkResult<Applied<ThreadLinkGroup>> {
    let tx = conn.unchecked_transaction()?;
    let mut current = store::slave_ids(&tx, master_thread_id)?;
    let mut requested = slave_thread_ids.to_vec();
    current.sort();
    requested.sort();
    if current != requested {
        return Err(ThreadLinkError::new(
            codes::THREAD_LINK_STATE_CONFLICT,
            "sub-conversations changed elsewhere; reload and retry",
        ));
    }
    for (index, slave) in slave_thread_ids.iter().enumerate() {
        let sort_order = i64::try_from(index).unwrap_or(i64::MAX);
        store::set_sort_order(&tx, slave, sort_order)?;
    }
    let value = group_of(&tx, master_thread_id)?;
    tx.commit()?;
    Ok(Applied {
        value,
        changed_masters: vec![master_thread_id.to_owned()],
    })
}

/// 对话删除时的级联：删它作为两端的所有关系，通知受影响的组。
pub fn on_thread_deleted(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    let masters = store::delete_thread(conn, thread_id)?;
    notify_changed(&masters);
    Ok(())
}

/// 与该对话有关的主对话：它自己有从对话时含它自己，它是从对话时含它的主对话。
fn masters_of(conn: &Connection, thread_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut masters = Vec::new();
    if !store::slave_ids(conn, thread_id)?.is_empty() {
        masters.push(thread_id.to_owned());
    }
    if let Some(row) = store::get(conn, thread_id)? {
        push_unique(&mut masters, &row.master_thread_id);
    }
    Ok(masters)
}

/// 对话改归属项目后重算跨项目标记；组里展示的项目也变了，所以有关的组都通知。
pub fn on_workspace_changed(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    let mut masters = store::refresh_cross_workspace(conn, thread_id)?;
    for master in masters_of(conn, thread_id)? {
        push_unique(&mut masters, &master);
    }
    notify_changed(&masters);
    Ok(())
}

/// 改归属项目的命令在自身事务提交后调用：跨项目标记只影响左栏展示，失败只记日志，
/// 不让已生效的改绑报错（下次改归属或重新挂接时会再算一次）。
pub fn refresh_after_workspace_change(conn: &Connection, thread_id: &str) {
    if let Err(error) = on_workspace_changed(conn, thread_id) {
        tracing::warn!(%error, thread_id, "refresh thread link cross_workspace failed");
    }
}

/// 广播 `thread_link_changed`；没有受影响的组时不发。
pub fn notify_changed(master_thread_ids: &[String]) {
    if master_thread_ids.is_empty() {
        return;
    }
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = ThreadLinkChangedPayload {
        master_thread_ids: master_thread_ids.to_vec(),
    };
    if let Err(error) = app.emit(crate::ipc::constants::events::THREAD_LINK_CHANGED, payload) {
        tracing::warn!(%error, "emit thread_link_changed failed");
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
