//! 宿主启动后的收尾：每个进程对每个用户库只做一次（第一次打开时）。
//!
//! 1. 上一个进程留下的投递认领全部放回待投（它们不可能再被结算）。
//! 2. open 且执行中的任务标为「宿主重启」，并排一条恢复说明；已经有没送出的恢复说明就不再排，
//!    送达后由水位（`delivered_seq`）挡住重复投递。
//! 3. 策略版本变了：只给运行中的任务投一条「策略已变」通知，不改授权；下次越档时重校会拒绝。

use super::codes::IssueResult;
use super::constants::{
    history_kind as hk, HISTORY_ACTOR_HOST, POLICY_CHANGED_NOTE, POLICY_SEEN_KEY,
    RESUME_AFTER_RESTART_NOTE,
};
use super::delivery;
use super::mandate::Policy;
use super::model::{Activity, DeliveryKind, IssueRecord, Phase};
use super::review::issue_actor;
use super::rows::{self, add_history, STATE_CLAIMED, STATE_PENDING};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

fn done_roots() -> &'static Mutex<HashSet<PathBuf>> {
    static ROOTS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    ROOTS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 本进程第一次打开这个用户的任务库时返回 `true`（并记下）。
pub fn first_open(user_root: &Path) -> bool {
    done_roots()
        .lock()
        .map(|mut roots| roots.insert(user_root.to_path_buf()))
        .unwrap_or(false)
}

fn has_unsent(conn: &Connection, issue_id: &str, kind: DeliveryKind) -> IssueResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM issue_delivery d JOIN issue i ON i.id = d.issue_id
             WHERE d.issue_id = ?1 AND d.kind = ?2 AND d.state IN (?3, ?4)
               AND d.seq > i.delivered_seq)",
        params![issue_id, kind.as_str(), STATE_PENDING, STATE_CLAIMED],
        |row| row.get(0),
    )?)
}

fn running(conn: &Connection, now: i64) -> IssueResult<Vec<IssueRecord>> {
    Ok(rows::list(conn, true, now)?
        .into_iter()
        .filter(|issue| {
            issue.phase == Phase::Open
                && issue.assignee_thread_id.is_some()
                && issue.activity == Activity::Running
        })
        .collect())
}

fn notify(
    conn: &Connection,
    issue: &IssueRecord,
    kind: DeliveryKind,
    body: &str,
    now: i64,
) -> IssueResult<bool> {
    let Some(thread) = &issue.assignee_thread_id else {
        return Ok(false);
    };
    if has_unsent(conn, &issue.id, kind)? {
        return Ok(false);
    }
    let actor = issue_actor(conn, &issue.id)?;
    // 非本人发起的任务（41-3 之后才会有）不走普通用户消息，这里跳过而不是报错。
    Ok(delivery::enqueue(conn, &actor, &issue.id, thread, kind, body, now).is_ok())
}

/// 宿主重启标记 + 恢复说明。返回被改动的任务。
pub fn mark_host_restarted(conn: &Connection, now: i64) -> IssueResult<Vec<IssueRecord>> {
    delivery::release_stale_claims(conn)?;
    let issues = running(conn, now)?;
    for issue in &issues {
        conn.execute(
            "UPDATE issue SET host_restarted = 1, updated_at = ?1 WHERE id = ?2",
            params![now, issue.id],
        )?;
        add_history(
            conn,
            &issue.id,
            HISTORY_ACTOR_HOST,
            hk::HOST_RESTARTED,
            "",
            now,
        )?;
        notify(
            conn,
            issue,
            DeliveryKind::Resume,
            RESUME_AFTER_RESTART_NOTE,
            now,
        )?;
    }
    Ok(issues)
}

/// 策略版本与上次通知时不同：给运行中的任务各投一条通知。第一次（库里没有记录）只记下版本。
pub fn notify_policy_change(
    conn: &Connection,
    policy: &Policy,
    now: i64,
) -> IssueResult<Vec<IssueRecord>> {
    let version = policy.version();
    let seen: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            [POLICY_SEEN_KEY],
            |row| row.get(0),
        )
        .optional()?;
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![POLICY_SEEN_KEY, version],
    )?;
    if seen.is_none() || seen.as_deref() == Some(version.as_str()) {
        return Ok(Vec::new());
    }
    let issues = running(conn, now)?;
    for issue in &issues {
        add_history(
            conn,
            &issue.id,
            HISTORY_ACTOR_HOST,
            hk::POLICY_CHANGED,
            &version,
            now,
        )?;
        notify(
            conn,
            issue,
            DeliveryKind::PolicyChanged,
            POLICY_CHANGED_NOTE,
            now,
        )?;
    }
    Ok(issues)
}

/// 本进程第一次打开时做完上面两件事；返回需要发投递事件的对话。
pub fn on_first_open(conn: &mut Connection, policy: &Policy, now: i64) -> IssueResult<Vec<String>> {
    let tx = conn.transaction()?;
    let mut issues = mark_host_restarted(&tx, now)?;
    issues.extend(notify_policy_change(&tx, policy, now)?);
    tx.commit()?;
    let mut threads: Vec<String> = issues
        .into_iter()
        .filter_map(|issue| issue.assignee_thread_id)
        .collect();
    threads.sort();
    threads.dedup();
    Ok(threads)
}

/// 对话被删除：任务保留，关联标为已删除，发往它的投递作废。返回受影响的任务。
pub fn on_thread_deleted(
    conn: &mut Connection,
    thread_id: &str,
    now: i64,
) -> IssueResult<Vec<String>> {
    let tx = conn.transaction()?;
    let ids: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT issue_id FROM issue_link WHERE kind = 'thread' AND value = ?1
                 AND deleted = 0",
        )?;
        let rows = stmt.query_map([thread_id], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    tx.execute(
        "UPDATE issue_link SET deleted = 1 WHERE kind = 'thread' AND value = ?1",
        [thread_id],
    )?;
    delivery::drop_for_thread(&tx, thread_id)?;
    for id in &ids {
        add_history(
            &tx,
            id,
            HISTORY_ACTOR_HOST,
            hk::THREAD_DELETED,
            thread_id,
            now,
        )?;
    }
    tx.commit()?;
    Ok(ids)
}
