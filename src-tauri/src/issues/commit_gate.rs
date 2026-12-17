//! 本地提交守门（Q175-D5 / Q179 分歧二）：shell 命令里有 `git commit`（[`super::classify_commit`]），
//! 且会话归属链上有 open 任务的授权低于 [`Tier::Commit`]（外部来源交给 Agent 的 `local_edit`、
//! 本人选的 `read_only` / `local_edit`）时，按提交档走 [`super::gate`] 重校：拦下、转「等我审」、写审计。
//!
//! 先只读预检（[`below_commit`]，三态），只有真要拦时才进 `gate` 或写库：
//!
//! - [`CommitCheck::Below`]：链上有 open 任务授权低于提交档 → 按提交档进 `gate` 重校，拦下、转「等我审」、写审计。
//! - [`CommitCheck::Unclear`]：已经确定是任务 shell（`Binding::Chain`），但链上的 open 任务或其授权读不出来 →
//!   拒绝 `git commit`（`ISSUE_GATE_STORE_UNREADABLE`）并打 warn；能定位到任务 id 的尽力转「等我审」。
//! - [`CommitCheck::NotBelow`]：放行，不写审计。包括授权都到提交档及以上，以及下面三种
//!   **无法判定是任务 shell** 的情况——按 `gate::fail_closed` 的默认档放行到 commit：
//!   1. `Binding::Unbound`：没有任务库（没带 thread 在 [`guard_commit`] 入口就放行）；
//!   2. `Binding::Chain` 但链上没有 open 任务：普通对话；
//!   3. `Binding::Unclear`：父对话查找本身出错或任务库打不开。放行时打 `tracing::warn!`（thread、code、why）留痕。

use super::audit;
use super::binding::{bind, store_unreadable_why, Binding};
use super::classify_commit::is_git_commit;
use super::codes::{IssueResult, ISSUE_GATE_STORE_UNREADABLE};
use super::constants::{history_kind as hk, HISTORY_ACTOR_HOST};
use super::gate::{guard_with_passes, ParentLookup};
use super::mandate::{self, Policy};
use super::one_shot::Pass;
use super::tier::Tier;
use rusqlite::{params, Connection};
use std::path::Path;

/// 任务 shell 读不出授权时拒绝 `git commit` 的说明（接在 `码: why` 后面）。
const UNCLEAR_DENIED_MESSAGE: &str =
    "，这是任务会话但读不出任务授权，git commit 已拦下。请在原对话里重试，或由本人操作";

/// [`below_commit`] 的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommitCheck {
    /// 链上有 open 任务的授权低于提交档。
    Below,
    /// 不用拦（含无法判定是任务 shell 的三种情况，见模块注释）。
    NotBelow,
    /// 任务 shell 但读不出授权；`issue_ids` 是已定位到的 open 任务（连任务都读不出时为空）。
    Unclear {
        code: &'static str,
        why: String,
        issue_ids: Vec<String>,
    },
}

fn unreadable(error: &dyn std::fmt::Display, issue_ids: Vec<String>) -> CommitCheck {
    CommitCheck::Unclear {
        code: ISSUE_GATE_STORE_UNREADABLE,
        why: store_unreadable_why(error),
        issue_ids,
    }
}

/// 归属链上有没有授权低于提交档的 open 任务。只读：不写审计、不吊销、不转「等我审」。
pub fn below_commit(user_root: &Path, thread: &str, parents: &dyn ParentLookup) -> CommitCheck {
    let (chain, conn) = match bind(user_root, thread, parents) {
        Binding::Unbound => return CommitCheck::NotBelow,
        Binding::Unclear { code, why } => {
            tracing::warn!(
                thread,
                code,
                why = why.as_str(),
                "父链查不清，按 fail_closed 默认档放行 commit"
            );
            return CommitCheck::NotBelow;
        }
        Binding::Chain { chain, conn } => (chain, conn),
    };
    let rows = match super::rows::open_for_threads(&conn, &chain, super::store::now_ms()) {
        Ok(rows) => rows,
        Err(e) => return unreadable(&e, Vec::new()),
    };
    let mut below = false;
    for row in &rows {
        match mandate::latest(&conn, &row.record.id) {
            Ok(Some(m)) if m.max_tier < Tier::Commit => below = true,
            Ok(_) => {}
            Err(e) => {
                let ids = rows.iter().map(|r| r.record.id.clone()).collect();
                return unreadable(&e, ids);
            }
        }
    }
    if below {
        CommitCheck::Below
    } else {
        CommitCheck::NotBelow
    }
}

/// 把读不出授权的任务转「等我审」（记越档待批 = 提交档）并写一条拒绝审计。库本身可能已坏，尽力而为。
fn escalate_unclear(
    conn: &mut Connection,
    issue_ids: &[String],
    code: &str,
    detail: &str,
    now: i64,
) -> IssueResult<()> {
    let tx = conn.transaction()?;
    for id in issue_ids {
        tx.execute(
            "UPDATE issue SET escalation_tier = ?1, escalation_detail = ?2, updated_at = ?3
             WHERE id = ?4",
            params![Tier::Commit.as_str(), detail, now, id],
        )?;
        super::rows::add_history(&tx, id, HISTORY_ACTOR_HOST, hk::ESCALATION, detail, now)?;
        audit::record(
            &tx,
            &audit::Entry {
                issue_id: id,
                kind: audit::KIND_ESCALATION,
                mandate_id: None,
                tier: Some(Tier::Commit),
                allowed: false,
                reason: code,
                detail,
            },
            now,
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// [`CommitCheck::Unclear`] 的处理：打 warn、能定位到任务就转「等我审」，总是拒绝。
fn deny_unclear(
    user_root: &Path,
    thread: &str,
    code: &str,
    why: &str,
    issue_ids: &[String],
    detail: &str,
) -> Result<(), String> {
    tracing::warn!(thread, code, why, "任务会话读不出授权，拦下 git commit");
    if !issue_ids.is_empty() {
        let escalated = super::store::open(user_root)
            .map_err(|e| e.to_string())
            .and_then(|mut conn| {
                escalate_unclear(&mut conn, issue_ids, code, detail, super::store::now_ms())
                    .map_err(|e| e.to_string())
            });
        match escalated {
            Ok(()) => super::events::changed_many(issue_ids),
            Err(error) => tracing::warn!(thread, %error, "读不出授权的任务没能转「等我审」"),
        }
    }
    Err(format!("{code}: {why}{UNCLEAR_DENIED_MESSAGE}"))
}

/// 可测入口：父对话查找与策略由调用方给。只留给测试。
#[cfg(test)]
pub fn guard_commit_with(
    user_root: &Path,
    thread: &str,
    command: &str,
    policy: &Policy,
    parents: &dyn ParentLookup,
) -> Result<(), String> {
    guard_commit_passes(user_root, thread, command, policy, parents, &[]).map(|_| ())
}

/// 同 `guard_commit_with`，带上同一次 shell 调用里 gate 已认出的一次性放行 `held`
/// （[`super::one_shot`]）：外部交接任务已凭放行做这条命令时，提交检查复用它，不再消费、不再拦。
/// `held` 为空时与原先完全一致。返回这次之后的全部放行。
pub fn guard_commit_passes(
    user_root: &Path,
    thread: &str,
    command: &str,
    policy: &Policy,
    parents: &dyn ParentLookup,
    held: &[Pass],
) -> Result<Vec<Pass>, String> {
    if !is_git_commit(command) {
        return Ok(held.to_vec());
    }
    let detail = super::one_shot::clip_detail(command);
    match below_commit(user_root, thread, parents) {
        CommitCheck::NotBelow => Ok(held.to_vec()),
        CommitCheck::Below => {
            let tier = Tier::Commit;
            guard_with_passes(user_root, thread, tier, &detail, policy, parents, held)
        }
        CommitCheck::Unclear {
            code,
            why,
            issue_ids,
        } => deny_unclear(user_root, thread, code, &why, &issue_ids, &detail).map(|()| Vec::new()),
    }
}

/// 单独做提交守门的异步入口（不带一次性放行）。生产路径 `gate::guard_shell_passes` 改走
/// `one_shot_shell`，那里按同一口径调 [`guard_commit_passes`]；这里只留给本模块测试。
#[cfg(test)]
pub async fn guard_commit(
    user_root: std::path::PathBuf,
    thread: Option<String>,
    command: &str,
) -> Result<(), String> {
    let Some(thread) = super::binding::thread_of(thread) else {
        return Ok(());
    };
    if !is_git_commit(command) {
        return Ok(());
    }
    let command = command.to_owned();
    tokio::task::spawn_blocking(move || {
        // 连接从池里借（Q-286），父对话查找只读。
        crate::storage::db::user_db_pool::with_optional_user_db(&user_root, |user_db| {
            let parents = super::gate::HostParents { user_db };
            guard_commit_with(&user_root, &thread, &command, &Policy::current(), &parents)
        })
    })
    .await
    .map_err(|e| format!("{}: {e}", super::codes::ISSUE_MANDATE_DENIED))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::issues::tests::fixtures::{create_with, db, parents, tier, AGENT};

    #[test]
    fn below_commit_reads_latest_mandate() {
        let (dir, mut conn) = db();
        let lookup = parents(&[]);
        let not_below = CommitCheck::NotBelow;
        assert_eq!(
            below_commit(dir.path(), AGENT, &lookup),
            not_below,
            "没有任务"
        );
        create_with(&mut conn, |i| tier(i, Tier::Commit));
        assert_eq!(below_commit(dir.path(), AGENT, &lookup), not_below);
        create_with(&mut conn, |i| tier(i, Tier::LocalEdit));
        assert_eq!(below_commit(dir.path(), AGENT, &lookup), CommitCheck::Below);
    }

    #[test]
    fn non_commit_commands_pass_without_lookup() {
        let (dir, mut conn) = db();
        create_with(&mut conn, |i| tier(i, Tier::ReadOnly));
        let lookup = parents(&[]);
        let policy = Policy::current();
        assert!(guard_commit_with(dir.path(), AGENT, "git status", &policy, &lookup).is_ok());
        assert!(guard_commit_with(dir.path(), AGENT, "git commit -m x", &policy, &lookup).is_err());
    }

    #[test]
    fn unclear_helpers_use_store_code_and_escalate() {
        let (dir, mut conn) = db();
        let issue = create_with(&mut conn, |i| tier(i, Tier::LocalEdit));
        let CommitCheck::Unclear {
            code, issue_ids, ..
        } = unreadable(&"x", vec![issue.id.clone()])
        else {
            panic!("应为 Unclear");
        };
        assert_eq!(code, ISSUE_GATE_STORE_UNREADABLE);
        escalate_unclear(&mut conn, &issue_ids, code, "git commit", 1).unwrap();
        let record = crate::issues::rows::get(&conn, &issue.id, 1)
            .unwrap()
            .record;
        assert_eq!(record.escalation_tier, Some(Tier::Commit));
        let err = deny_unclear(dir.path(), AGENT, code, "why", &[], "git commit").unwrap_err();
        assert!(err.starts_with(ISSUE_GATE_STORE_UNREADABLE), "{err}");
    }

    #[tokio::test]
    async fn async_entry_without_thread_passes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        assert!(guard_commit(root.clone(), None, "git commit").await.is_ok());
        assert!(guard_commit(root, Some("t".into()), "git status")
            .await
            .is_ok());
    }
}
