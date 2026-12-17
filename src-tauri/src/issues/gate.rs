//! Gateway 接入：越档动作（推送 / 开 PR / 合并）执行前按任务授权重校。
//!
//! 只约束「有 open 任务派给它」的会话：调用方 thread 沿归属链（自己 → 工作树作用域的父对话 →
//! 子代理的父对话）在 `issues.db` 里查。查不到任务的普通对话不受影响。
//! 重校不通过就拒绝，并把任务转「等我审」（记越档待批），审计里留下结果与原因码。
//!
//! fail-closed：请求带了 thread_id，但会话查不到、父链断了、`user.db` / `issues.db` 读不了时，
//! 按默认档（[`SELF_DISPATCH_DEFAULT_TIER`]，只到本地提交）处理，拒绝推送 / 开 PR / 合并，
//! 每种原因返回独立错误码（见 [`super::owner::ChainFault`] 与 `ISSUE_GATE_STORE_UNREADABLE`）。
//! 只有两种情况照常放行：请求没带 thread_id；本机从没建过任务（没有 `issues.db`）。

use super::audit;
use super::binding::{bind, no_issue_store, store_unreadable_why, thread_of, Binding};
use super::codes::{IssueResult, ReasonCode, ISSUE_GATE_STORE_UNREADABLE, ISSUE_MANDATE_DENIED};
use super::constants::history_kind as hk;
use super::mandate::{self, Policy, REVOKE_REVALIDATION};
use super::one_shot::{self, Admitted, ExecPass, Pass};
pub use super::owner::{owner_chain, HostParents, ParentLookup};
use super::revalidate::revalidate;
use super::rows::{self, add_history};
use super::tier::{Tier, SELF_DISPATCH_DEFAULT_TIER};
use rusqlite::{params, Connection, TransactionBehavior};
use std::path::{Path, PathBuf};

const DENIED_PREFIX: &str = ISSUE_MANDATE_DENIED;

/// 被拦下的动作。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Denied {
    pub issue_id: String,
    pub reason: ReasonCode,
}

impl Denied {
    pub fn message(&self, tier: Tier) -> String {
        format!(
            "{DENIED_PREFIX}: 任务 {} 的授权不允许 {}（{}），已转给本人审批，请等待本人处理后再试",
            self.issue_id,
            tier.as_str(),
            self.reason.as_str()
        )
    }
}

/// [`check_with`] 的结果：`Ok(被改动的任务 id)`，或 `Err((拦下的原因, 被改动的任务 id))`。
pub type GateOutcome = Result<Vec<String>, (Denied, Vec<String>)>;

/// 归属或任务库查不清时的处理：按默认档放行到本地提交，更高的档一律拒绝。
pub fn fail_closed(tier: Tier, code: &str, why: &str) -> Result<(), String> {
    if tier <= SELF_DISPATCH_DEFAULT_TIER {
        return Ok(());
    }
    tracing::warn!(code, why, tier = tier.as_str(), "issues gate fail-closed");
    Err(format!(
        "{code}: {why}，无法确认任务授权，按默认授权只允许到本地提交，{} 已拦下。请在原对话里重试，或由本人操作",
        tier.as_str()
    ))
}

/// 对归属链上的 open 任务重校 `tier`。全部通过返回 `Ok`；任何一个不通过就把它转「等我审」。
/// 返回被改动的任务 id，供调用方发变更事件。
///
/// 同时认外部交接任务的一次性放行（[`one_shot::admits`]）：重校不通过但放行三项全中的
/// 任务不转「等我审」，越档审计记 `one_shot`。整次通过才记消费，并返回这次认出的放行
/// （含 `held` 里复用的），供同一次调用里随后的检查与执行层使用；被拦下时不消费、不返回放行。
pub fn check_with(
    conn: &Connection,
    chain: &[String],
    tier: Tier,
    detail: &str,
    policy: &Policy,
    held: &[Pass],
    now: i64,
) -> IssueResult<(GateOutcome, Vec<Pass>)> {
    // 写库前统一截断：超长的原文带截断标记，一次性放行只认这个标记（幂等，调用方截过也一样）。
    let detail = one_shot::clip_detail(detail);
    let detail = detail.as_str();
    let issues = rows::open_for_threads(conn, chain, now)?;
    let mut touched = Vec::new();
    let mut denied = None;
    let mut admitted = Vec::new();
    for row in issues {
        let id = row.record.id;
        let current = mandate::latest(conn, &id)?;
        let checked = revalidate(current.as_ref(), tier, policy);
        let pass = match checked {
            Ok(()) => None,
            Err(reason) => one_shot::admits(conn, &id, tier, detail, reason, held)?,
        };
        let reason = checked.err().map_or(audit::REASON_OK, |r| r.as_str());
        for (kind, allowed, reason) in [
            (audit::KIND_REVALIDATE, checked.is_ok(), reason),
            match pass {
                Some(_) => (audit::KIND_ESCALATION, true, audit::REASON_ONE_SHOT),
                None => (audit::KIND_ESCALATION, checked.is_ok(), reason),
            },
        ] {
            audit::record(
                conn,
                &audit::Entry {
                    issue_id: &id,
                    kind,
                    mandate_id: current.as_ref().map(|m| m.id.as_str()),
                    tier: Some(tier),
                    allowed,
                    reason,
                    detail,
                },
                now,
            )?;
        }
        let Err(reason) = checked else { continue };
        if let (Some(current), true) = (&current, reason.invalidates_mandate()) {
            mandate::revoke(conn, current, REVOKE_REVALIDATION, reason.as_str(), now)?;
        }
        if let Some(pass) = pass {
            admitted.push(pass);
            continue;
        }
        conn.execute(
            "UPDATE issue SET escalation_tier = ?1, escalation_detail = ?2, updated_at = ?3
             WHERE id = ?4",
            params![tier.as_str(), detail, now, id],
        )?;
        add_history(
            conn,
            &id,
            super::constants::HISTORY_ACTOR_HOST,
            hk::ESCALATION,
            detail,
            now,
        )?;
        touched.push(id.clone());
        if denied.is_none() {
            denied = Some(Denied {
                issue_id: id,
                reason,
            });
        }
    }
    if let Some(denied) = denied {
        return Ok((Err((denied, touched)), Vec::new()));
    }
    let mut passes = Vec::new();
    for found in admitted {
        if let Admitted::Fresh(pass) = &found {
            one_shot::consume(conn, pass, now)?;
        }
        passes.push(found.into_pass());
    }
    Ok((Ok(touched), one_shot::merge(held, passes)))
}

fn store_unreadable(tier: Tier, error: &dyn std::fmt::Display) -> Result<(), String> {
    fail_closed(
        tier,
        ISSUE_GATE_STORE_UNREADABLE,
        &store_unreadable_why(error),
    )
}

/// 阻塞版入口：打开两个库、走严格归属链、重校。
pub fn guard_blocking(
    user_root: &Path,
    thread: &str,
    tier: Tier,
    detail: &str,
    policy: &Policy,
) -> Result<(), String> {
    if no_issue_store(user_root) {
        return Ok(());
    }
    // 每次工具执行都要判：连接从池里借（Q-286），父对话查找只读。
    crate::storage::db::user_db_pool::with_optional_user_db(user_root, |user_db| {
        let parents = HostParents { user_db };
        guard_with(user_root, thread, tier, detail, policy, &parents)
    })
}

/// [`guard_blocking`] 的可测部分：父对话查找由调用方给。
pub fn guard_with(
    user_root: &Path,
    thread: &str,
    tier: Tier,
    detail: &str,
    policy: &Policy,
    parents: &dyn ParentLookup,
) -> Result<(), String> {
    guard_with_passes(user_root, thread, tier, detail, policy, parents, &[]).map(|_| ())
}

/// 同 [`guard_with`]，带上同一次调用里已认出的放行 `held`，返回这次之后的全部放行（[`check_with`]）。
pub fn guard_with_passes(
    user_root: &Path,
    thread: &str,
    tier: Tier,
    detail: &str,
    policy: &Policy,
    parents: &dyn ParentLookup,
    held: &[Pass],
) -> Result<Vec<Pass>, String> {
    let (chain, mut conn) = match bind(user_root, thread, parents) {
        Binding::Unbound => return Ok(held.to_vec()),
        Binding::Unclear { code, why } => {
            return fail_closed(tier, code, &why).map(|()| held.to_vec())
        }
        Binding::Chain { chain, conn } => (chain, conn),
    };
    // IMMEDIATE：一开始就拿写锁，两个连接不会同时读到同一条未消费的放行。
    let tx = match conn.transaction_with_behavior(TransactionBehavior::Immediate) {
        Ok(tx) => tx,
        Err(e) => return store_unreadable(tier, &e).map(|()| held.to_vec()),
    };
    let now = super::store::now_ms();
    let (outcome, passes) = match check_with(&tx, &chain, tier, detail, policy, held, now) {
        Ok(found) => found,
        Err(e) => return store_unreadable(tier, &e).map(|()| held.to_vec()),
    };
    if let Err(e) = tx.commit() {
        return store_unreadable(tier, &e).map(|()| held.to_vec());
    }
    match outcome {
        Ok(touched) => {
            super::events::changed_many(&touched);
            Ok(passes)
        }
        Err((denied, touched)) => {
            super::events::changed_many(&touched);
            Err(denied.message(tier))
        }
    }
}

/// Gateway 路由用的异步入口。没有 thread 的调用不归任何任务，放行。
pub async fn guard(
    user_root: PathBuf,
    thread: Option<String>,
    tier: Tier,
    detail: String,
) -> Result<(), String> {
    let Some(thread) = thread_of(thread) else {
        return Ok(());
    };
    tokio::task::spawn_blocking(move || {
        guard_blocking(&user_root, &thread, tier, &detail, &Policy::current())
    })
    .await
    .map_err(|e| format!("{DENIED_PREFIX}: {e}"))?
}

/// shell 命令的入口：认不出越档动作时放行；只为外部交接任务只读查一下有没有按执行层拦下批准的放行
/// （[`super::one_shot::pending`]），本人任务结果不变。
///
/// 开常驻终端（[`ShellLaunch::Persistent`]）时先过 [`super::terminal_gate`]：常驻终端里后写入的
/// 命令不再逐条分档，所以受任务约束的会话不许开；不受约束的会话照旧往下走分档。
///
/// `script_path` 只把「解释器 + 脚本路径」交到这里，脚本内容看不到：受任务约束的会话在 sidecar 调用层
/// 经 [`super::indirect_gate::IndirectAction::ScriptPath`] 直接拒绝，不进到这里。
///
/// `git commit` 另过 [`super::commit_gate`]：只在授权低于提交档时拦（Q175-D5）。
///
/// 外部交接任务的一次性放行与交给执行层的 [`ExecPass`] 见 [`guard_shell_passes`]（路由走那个入口，
/// 这里只留给测试）。
#[cfg(test)]
pub async fn guard_shell(
    user_root: PathBuf,
    thread: Option<String>,
    command: &str,
    launch: ShellLaunch,
) -> Result<(), String> {
    guard_shell_passes(user_root, thread, command, launch)
        .await
        .map(|_| ())
}

/// 同 [`guard_shell`]，返回本次调用里 gate 认出的一次性放行，路由沿同一次调用交给执行层。
/// 步骤与 [`guard_shell`] 一致（常驻终端 → 命令分档 → 提交守门），只是放行沿途传递，见
/// [`super::one_shot_shell`]。
pub async fn guard_shell_passes(
    user_root: PathBuf,
    thread: Option<String>,
    command: &str,
    launch: ShellLaunch,
) -> Result<ExecPass, String> {
    if launch == ShellLaunch::Persistent {
        let action = super::terminal_gate::TerminalAction::Persistent;
        super::terminal_gate::guard(user_root.clone(), thread.clone(), action).await?;
    }
    super::one_shot_shell::guard_command(user_root, thread, command).await
}

/// `shell_execute` 的启动方式，由路由侧从请求的 mode 算出（本模块不认 mode 字符串）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellLaunch {
    Oneshot,
    /// 创建常驻终端。
    Persistent,
}

impl ShellLaunch {
    pub fn of(persistent: bool) -> Self {
        if persistent {
            Self::Persistent
        } else {
            Self::Oneshot
        }
    }
}

/// 沙箱分支合并与 `apply(commit=true)` 的入口：按合并档重校。
pub async fn guard_merge(user_root: PathBuf, thread: &str, target: &str) -> Result<(), String> {
    let detail = format!("{MERGE_DETAIL_PREFIX}{target}");
    guard(user_root, Some(thread.to_owned()), Tier::Merge, detail).await
}

const MERGE_DETAIL_PREFIX: &str = "sandbox merge: ";

/// 审计里记下的命令截断长度。
pub(super) const DETAIL_MAX_CHARS: usize = 400;
