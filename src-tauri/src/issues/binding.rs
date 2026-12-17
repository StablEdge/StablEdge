//! 「会话是否受任务约束」的唯一判定。越档重校（[`super::gate`]）、终端守门
//! （[`super::terminal_gate`]）与间接执行守门（[`super::indirect_gate`]）共用 [`bind`]，
//! 口径一致：没有任务库就不受约束；归属链或任务库查不清时 fail-closed，带上对应的 `ISSUE_GATE_*`。
//! 后两者只关心「受不受约束」，用 [`constraint`] / [`constraint_blocking`]。
//! 读库走 [`super::gate_read`] 的短等待：任务库忙报 `ISSUE_GATE_STORE_BUSY`，与读不了分开。

use super::codes::{IssueResult, ISSUE_GATE_STORE_UNREADABLE};
use super::gate_read;
use super::owner::{owner_chain_strict, HostParents, ParentLookup};
use rusqlite::Connection;
use std::path::Path;

/// 会话与任务库的关系。
pub enum Binding {
    /// 本机从没建过任务（没有 `issues.db`）。
    Unbound,
    /// 归属链查不清或任务库打不开；`code` 是对应的 `ISSUE_GATE_*`。
    Unclear { code: &'static str, why: String },
    /// 严格归属链与打开的任务库；链上有没有 open 任务由调用方在这个库上查。
    Chain {
        chain: Vec<String>,
        conn: Connection,
    },
}

pub fn bind(user_root: &Path, thread: &str, parents: &dyn ParentLookup) -> Binding {
    if no_issue_store(user_root) {
        return Binding::Unbound;
    }
    let chain = match chain_of(thread, parents) {
        Ok(chain) => chain,
        Err((code, why)) => return Binding::Unclear { code, why },
    };
    match gate_read::open_probed(user_root) {
        Ok(conn) => Binding::Chain { chain, conn },
        Err(fault) => Binding::Unclear {
            code: fault.code,
            why: fault.why,
        },
    }
}

/// 严格归属链；查不清时给出 `(ISSUE_GATE_*, 原因)`。
pub(crate) fn chain_of(
    thread: &str,
    parents: &dyn ParentLookup,
) -> Result<Vec<String>, (&'static str, String)> {
    owner_chain_strict(thread, parents).map_err(|fault| (fault.code(), fault.describe().to_owned()))
}

/// 从没建过任务的用户没有任务库，也就没有任何会话受约束。
pub fn no_issue_store(user_root: &Path) -> bool {
    !user_root.join(super::constants::ISSUES_DB_FILE).exists()
}

pub fn store_unreadable_why(error: &dyn std::fmt::Display) -> String {
    format!("任务库读写失败（{error}）")
}

/// 短等待加退避后仍拿不到读锁：任务库正被别的写事务占着，稍后重试即可。
/// 拒绝消息开头已带 `ISSUE_GATE_STORE_BUSY`（越档重校）或 `[ISSUE_GATE_STORE_BUSY]`（执行封顶），这里不重复。
pub fn store_busy_why(error: &dyn std::fmt::Display) -> String {
    format!("任务库忙（{error}），暂时无法判定，可稍后重试")
}

/// 会话是否受任务约束（不重校档位，只看归属链上有没有 open 任务）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Constraint {
    /// 没有任务库，或归属链上没有 open 任务。
    Free,
    /// 归属链上第一条 open 任务。
    Bound { issue_id: String },
    /// 查不清；`code` 是对应的 `ISSUE_GATE_*`，调用方按受约束处理。
    Unclear { code: &'static str, why: String },
}

/// 与 [`bind`] 同口径，再查归属链上有没有 open 任务。只读：在 [`gate_read::with_snapshot`] 的快照上查。
pub fn constraint(user_root: &Path, thread: &str, parents: &dyn ParentLookup) -> Constraint {
    if no_issue_store(user_root) {
        return Constraint::Free;
    }
    let chain = match chain_of(thread, parents) {
        Ok(chain) => chain,
        Err((code, why)) => return Constraint::Unclear { code, why },
    };
    match gate_read::with_snapshot(user_root, |conn| open_on_chain(conn, &chain)) {
        Ok(found) => found,
        Err(fault) => Constraint::Unclear {
            code: fault.code,
            why: fault.why,
        },
    }
}

/// 在已打开（已探过读锁）的库上判定，与 [`constraint`] 同口径（批量判定用：一个快照里同时算封顶）。
pub fn constraint_on(conn: &Connection, thread: &str, parents: &dyn ParentLookup) -> Constraint {
    match chain_of(thread, parents) {
        Ok(chain) => open_on_chain(conn, &chain),
        Err((code, why)) => Constraint::Unclear { code, why },
    }
}

fn open_on_chain(conn: &Connection, chain: &[String]) -> Constraint {
    match first_open_issue(conn, chain) {
        Ok(None) => Constraint::Free,
        Ok(Some(issue_id)) => Constraint::Bound { issue_id },
        Err(e) => Constraint::Unclear {
            code: ISSUE_GATE_STORE_UNREADABLE,
            why: store_unreadable_why(&e),
        },
    }
}

/// 生产入口：父对话查找用 `user.db`（打不开时按查找失败处理）。
pub fn constraint_blocking(user_root: &Path, thread: &str) -> Constraint {
    if no_issue_store(user_root) {
        return Constraint::Free;
    }
    let user_db = crate::storage::db::open_user_db(user_root).ok();
    let parents = HostParents {
        user_db: user_db.as_ref(),
    };
    constraint(user_root, thread, &parents)
}

/// 归属链上第一条 open 任务的 id。
fn first_open_issue(conn: &Connection, chain: &[String]) -> IssueResult<Option<String>> {
    let rows = super::rows::open_for_threads(conn, chain, super::store::now_ms())?;
    Ok(rows.into_iter().next().map(|row| row.record.id))
}

/// 请求带的 thread_id；没带或全是空白时返回 `None`（不归任何任务）。
pub fn thread_of(thread: Option<String>) -> Option<String> {
    thread
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty())
}
