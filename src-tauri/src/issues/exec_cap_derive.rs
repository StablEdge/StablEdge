//! [`super::exec_cap`] 的推导：会话 → 封顶。fail-closed。生产入口 [`derive_blocking_checked`] 先看
//! [`super::exec_cap_cache`] 的短缓存（只缓存查清了的结论、相关事件即时失效），其余入口每次都查库。
//!
//! 1. 本机没有任务库 → [`Derived::Free`]；
//! 2. 任务库打不开、忙（短等待后仍拿不到读锁，[`super::gate_read`]）→ `NoExec`；
//! 3. 全局短路：open（`phase = 'open'`）且已派给会话的任务里没有外部任务 → `Free`；查询出错 → `NoExec`；
//! 4. 有外部任务时：请求缺 thread → `NoExec`；严格归属链查不清 → `NoExec`；
//! 5. 归属链上有外部任务：任一条不允许 → `NoExec`，全部允许 → `LocalEdit`；链上没有 → `Free`。
//!    允不允许看手动值，没有就看现算的默认值（[`super::exec_cap_choice::allowed`]）。
//!
//! 短路为什么安全：封顶只约束「归属链上有 open 外部任务」的会话。短路与严格链路用同一个外部判定
//! [`is_external`] 和同一个 open 口径；全局都没有 open 外部任务时，任何会话的链上也不可能有，
//! 严格链路的结论必然是 `Free`，短路只是跳过了一定得到同样结论的那段查询。任何查询出错都不短路。
//!
//! `*_checked` 版本把「查不清」（库忙 / 读不了 / 归属链查不清）单独以 [`DeriveFault`] 返回，带上
//! `ISSUE_GATE_*` 原因码：守门据此把原因码放进拒绝的 `reason`，缓存据此只缓存查清了的结论。

use super::binding::{no_issue_store, store_unreadable_why};
use super::codes::{IssueResult, ISSUE_GATE_STORE_UNREADABLE};
use super::exec_cap::ExecCap;
use super::exec_cap_choice::{allowed, deny_hint};
use super::gate_read::{self, StoreFault};
use super::intake::external_accept::handoff_actor;
use super::intake::public_constants::EVENT_KIND_ACTOR_TRUST;
use super::mandate::{initiator, Actor};
use super::model::IssueSource;
use super::owner::{owner_chain_strict, HostParents, ParentLookup};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// Agent 来源（本机另一个 Agent 新建的待办）的发起人前缀：不算外部。
const AGENT_INITIATOR_PREFIX: &str = "agent/";

/// 推导结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Derived {
    /// 不是外部任务会话，不封顶。
    Free,
    /// 外部任务会话（含查不清）。`issue_id` 是链上第一条外部任务（查不清时为 `None`）。
    Capped {
        cap: ExecCap,
        issue_id: Option<String>,
        why: String,
    },
}

#[cfg(test)]
impl Derived {
    pub fn cap(&self) -> Option<ExecCap> {
        match self {
            Derived::Free => None,
            Derived::Capped { cap, .. } => Some(*cap),
        }
    }
}

fn unclear(why: String) -> Derived {
    Derived::Capped {
        cap: ExecCap::NoExec,
        issue_id: None,
        why,
    }
}

/// 推导查不清：`code` 是 `ISSUE_GATE_STORE_BUSY` / `ISSUE_GATE_STORE_UNREADABLE` 或归属链的
/// `ISSUE_GATE_*`，`why` 给人看。守门按 `NoExec` 拒绝（[`DeriveFault::into_derived`]）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeriveFault {
    pub code: &'static str,
    pub why: String,
}

impl DeriveFault {
    pub fn into_derived(self) -> Derived {
        unclear(self.why)
    }

    fn store(error: &dyn std::fmt::Display) -> Self {
        Self {
            code: ISSUE_GATE_STORE_UNREADABLE,
            why: store_unreadable_why(error),
        }
    }
}

impl From<StoreFault> for DeriveFault {
    fn from(fault: StoreFault) -> Self {
        Self {
            code: fault.code,
            why: fault.why,
        }
    }
}

/// 内置来源：`IssueSource` 的内置变体，加上 UB 待办拉回的镜像（`issue.source` 存同步平台名，
/// 不在枚举里，见 `sync::stabledge_store::MIRROR_SOURCE`；Me 档没有镜像）。
fn builtin_source(raw: &str) -> bool {
    IssueSource::parse_builtin(raw).is_some() || super::sync_shared::todo::is_mirror_source(raw)
}

/// 任务是不是外部来源：来源不是内置来源（0.4.7 平台规格表里的外部平台，或任何认不出的
/// 字符串，失败即关闭）、外部交接、发起人是外部的人（非本机 Agent）、或有公开准入事件，任一即是。
/// 内置来源仍按后三条推导（行为不变）。
pub fn is_external(conn: &Connection, issue_id: &str) -> IssueResult<bool> {
    let source: Option<String> = conn
        .query_row(
            "SELECT source FROM issue WHERE id = ?1",
            params![issue_id],
            |row| row.get(0),
        )
        .optional()?;
    if source.is_some_and(|raw| !builtin_source(&raw)) {
        return Ok(true);
    }
    if handoff_actor(conn, issue_id)?.is_some() {
        return Ok(true);
    }
    if let Some(Actor::SourcePerson(who)) = initiator(conn, issue_id)? {
        if !who.starts_with(AGENT_INITIATOR_PREFIX) {
            return Ok(true);
        }
    }
    let trusted: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM issue_intake k JOIN issue_intake_event x ON x.intake_id = k.id
             WHERE k.issue_id = ?1 AND x.kind = ?2 LIMIT 1",
            params![issue_id, EVENT_KIND_ACTOR_TRUST],
            |row| row.get(0),
        )
        .optional()?;
    Ok(trusted.is_some())
}

/// 本人是否手动放开了这条任务（手动值为「允许」，[`super::exec_cap_choice::manual`]）。不含默认允许；
/// 封顶推导用的是生效值 [`super::exec_cap_choice::allowed`]；产品代码不再用它，只留给老用例。
#[cfg(test)]
pub fn released(conn: &Connection, issue_id: &str) -> IssueResult<bool> {
    use super::exec_cap_choice::{manual, ExecChoice};
    Ok(manual(conn, issue_id)? == Some(ExecChoice::Allow))
}

/// open 且已派给会话的外部任务：`(任务 id, 会话 id)`。
pub fn open_external(conn: &Connection, now: i64) -> IssueResult<Vec<(String, String)>> {
    let mut found = Vec::new();
    for record in super::rows::list(conn, true, now)? {
        let Some(thread) = record.assignee_thread_id.filter(|t| !t.trim().is_empty()) else {
            continue;
        };
        if is_external(conn, &record.id)? {
            found.push((record.id, thread));
        }
    }
    Ok(found)
}

/// 在打开的库上推导（测试注入父对话查找）。查不清折成 `NoExec`。
#[cfg(test)]
pub fn derive_on(
    conn: &Connection,
    thread: Option<&str>,
    parents: &dyn ParentLookup,
    now: i64,
) -> Derived {
    derive_on_checked(conn, thread, parents, now).unwrap_or_else(DeriveFault::into_derived)
}

/// `derive_on`，查不清时返回 [`DeriveFault`]。「缺 thread 且有已派出的外部任务」是查清了的结论
/// （`Ok(NoExec)`），不算查不清。
pub fn derive_on_checked(
    conn: &Connection,
    thread: Option<&str>,
    parents: &dyn ParentLookup,
    now: i64,
) -> Result<Derived, DeriveFault> {
    let externals = match open_external(conn, now) {
        Ok(found) if found.is_empty() => return Ok(Derived::Free),
        Ok(found) => found,
        Err(e) => return Err(DeriveFault::store(&e)),
    };
    // 空串或全空白的 thread 等同没带：不能当成一个「查不到父对话的独立会话」去走归属链，
    // 那样会被判成 Free，绕过封顶。所有入口（derive / derive_blocking / 直接调用）都在这里兜底。
    let Some(thread) = thread.map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(unclear("请求没带会话，且本机有已派出的外部任务".to_owned()));
    };
    let chain = owner_chain_strict(thread, parents).map_err(|fault| DeriveFault {
        code: fault.code(),
        why: fault.describe().to_owned(),
    })?;
    let mut first: Option<String> = None;
    for (issue_id, _) in externals.iter().filter(|(_, t)| chain.contains(t)) {
        match allowed(conn, issue_id) {
            Ok(true) => {
                first.get_or_insert_with(|| issue_id.clone());
            }
            Ok(false) => {
                return Ok(Derived::Capped {
                    cap: ExecCap::NoExec,
                    why: format!(
                        "会话在外部任务 {issue_id} 的归属链上{}",
                        deny_hint(conn, issue_id)
                    ),
                    issue_id: Some(issue_id.clone()),
                })
            }
            Err(e) => return Err(DeriveFault::store(&e)),
        }
    }
    Ok(match first {
        None => Derived::Free,
        Some(issue_id) => Derived::Capped {
            cap: ExecCap::LocalEdit,
            why: format!("会话在外部任务 {issue_id} 的归属链上，已允许运行命令和联网"),
            issue_id: Some(issue_id),
        },
    })
}

/// 打开任务库再推导（测试注入父对话查找）。查不清折成 `NoExec`。
#[cfg(test)]
pub fn derive(user_root: &Path, thread: Option<&str>, parents: &dyn ParentLookup) -> Derived {
    derive_checked(user_root, thread, parents).unwrap_or_else(DeriveFault::into_derived)
}

/// `derive`，查不清时返回 [`DeriveFault`]。读库走 [`gate_read::with_snapshot`]（短等待 + 退避）。
pub fn derive_checked(
    user_root: &Path,
    thread: Option<&str>,
    parents: &dyn ParentLookup,
) -> Result<Derived, DeriveFault> {
    if no_issue_store(user_root) {
        return Ok(Derived::Free);
    }
    gate_read::with_snapshot(user_root, |conn| {
        derive_on_checked(conn, thread, parents, super::store::now_ms())
    })?
}

/// 生产入口：父对话查找用 `user.db`（打不开时按查找失败处理）。查不清折成 `NoExec`。
pub fn derive_blocking(user_root: &Path, thread: Option<&str>) -> Derived {
    derive_blocking_checked(user_root, thread).unwrap_or_else(DeriveFault::into_derived)
}

/// [`derive_blocking`]，查不清时返回 [`DeriveFault`]。带 thread 时先看短缓存；失败不写缓存、不用旧缓存。
pub fn derive_blocking_checked(
    user_root: &Path,
    thread: Option<&str>,
) -> Result<Derived, DeriveFault> {
    if no_issue_store(user_root) {
        return Ok(Derived::Free);
    }
    super::exec_cap_cache::settled(user_root, thread, || {
        let user_db = crate::storage::db::open_user_db(user_root).ok();
        let parents = HostParents {
            user_db: user_db.as_ref(),
        };
        derive_checked(user_root, thread, &parents)
    })
}
