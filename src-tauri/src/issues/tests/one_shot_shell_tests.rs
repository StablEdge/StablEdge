//! Q196：shell 守门里的一次性放行。
//!
//! - 等价性：`read_only` / `local_edit` 下的 `git commit` 与 `git commit && git push`，本人任务和外部交接任务
//!   都照旧被拦；只有拿到一次性放行的那一次能过，同一条命令再来一次又被拦。
//! - 执行层：只认本次调用带进来的 [`ExecPass`]；第二次同一条命令带进来的是空的，照常注入阻断。

use super::fixtures::{create_with, db, parents, tier, NOW};
use super::one_shot_tests::{approve, handoff_with};
use crate::issues::audit;
use crate::issues::codes::ISSUE_MANDATE_DENIED;
use crate::issues::commit_gate::guard_commit_with;
use crate::issues::mandate::Policy;
use crate::issues::one_shot::ExecPass;
use crate::issues::one_shot_shell::{exec_detail, guard_command_with};
use crate::issues::tier::Tier;
use crate::issues::{gate, rows};
use std::path::Path;

const AGENT: &str = super::fixtures::AGENT;
const COMMIT: &str = "git add -A && git commit -m fix";
const COMMIT_PUSH: &str = "git commit -m fix && git push origin main";
/// 命令分档认不出的推送：只有执行层能拦。
const ALIAS_PUSH: &str = "git -c alias.p=push p origin HEAD";

fn run(root: &Path, command: &str) -> Result<ExecPass, String> {
    guard_command_with(root, AGENT, command, &Policy::current(), &parents(&[]))
}

fn denied(result: Result<ExecPass, String>) {
    let message = result.expect_err("应被拦");
    assert!(message.starts_with(ISSUE_MANDATE_DENIED), "{message}");
}

fn escalated(conn: &rusqlite::Connection, id: &str) -> Option<Tier> {
    rows::get(conn, id, NOW).unwrap().record.escalation_tier
}

/// 本人任务：低于提交档时 commit、commit+push 都拦，与单独走提交守门结论一致；没有放行。
#[test]
fn self_issue_below_commit_still_blocked() {
    for low in [Tier::ReadOnly, Tier::LocalEdit] {
        for command in [COMMIT, COMMIT_PUSH] {
            let (dir, mut conn) = db();
            let issue = create_with(&mut conn, |i| tier(i, low));
            denied(run(dir.path(), command));
            assert!(escalated(&conn, &issue.id).is_some(), "{low:?} {command}");
            let lookup = parents(&[]);
            let policy = Policy::current();
            let direct = guard_commit_with(dir.path(), AGENT, command, &policy, &lookup);
            assert!(direct.is_err(), "提交守门本身照旧拦：{low:?} {command}");
            let granted = audit::count(&conn, &issue.id, audit::KIND_ONE_SHOT_GRANTED).unwrap();
            assert_eq!(granted, 0);
        }
    }
}

/// 本人任务提交档：commit 放行（不写审计），commit+push 按推送档拦。与改动前一致。
#[test]
fn self_issue_commit_tier_unchanged() {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::Commit));
    assert!(run(dir.path(), COMMIT).unwrap().is_empty());
    assert_eq!(escalated(&conn, &issue.id), None);
    denied(run(dir.path(), COMMIT_PUSH));
    assert_eq!(escalated(&conn, &issue.id), Some(Tier::PushPr));
}

/// 外部交接任务：commit、commit+push 被拦；批准后同一条命令过一次，第二次又被拦。
#[test]
fn handoff_issue_passes_exactly_once() {
    for low in [Tier::ReadOnly, Tier::LocalEdit] {
        for command in [COMMIT, COMMIT_PUSH] {
            let (dir, mut conn) = db();
            let issue_id = handoff_with(&mut conn, low, "1");
            denied(run(dir.path(), command));
            assert!(escalated(&conn, &issue_id).is_some());
            approve(&mut conn, &issue_id);
            let pass = run(dir.path(), command).expect("批准后这一次放行");
            assert_eq!(escalated(&conn, &issue_id), None, "{low:?} {command}");
            assert_eq!(pass.covers_push(), command == COMMIT_PUSH);
            let consumed = audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_CONSUMED);
            assert_eq!(consumed.unwrap(), 1, "commit+push 只消费一次");
            denied(run(dir.path(), command));
            assert!(escalated(&conn, &issue_id).is_some(), "第二次重新待批");
        }
    }
}

/// 外部交接任务：批准的是 commit，换成别的提交说明不放行。
#[test]
fn handoff_commit_with_other_message_is_blocked() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    denied(run(dir.path(), COMMIT));
    approve(&mut conn, &issue_id);
    denied(run(dir.path(), "git add -A && git commit -m other"));
    assert!(
        run(dir.path(), COMMIT).is_ok(),
        "原命令的放行没被别的命令用掉"
    );
}

/// 执行层拦下的间接推送：批准后重试，执行前就把放行认出来交给执行层；第二次执行时带进来的是空的。
#[test]
fn exec_layer_push_gets_pass_only_on_the_approved_run() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    assert!(run(dir.path(), ALIAS_PUSH).unwrap().is_empty());
    // 执行层命中哨兵后补走的 gate（同路由侧 `check_output`）：拦下、转「等我审」。
    let lookup = parents(&[]);
    let policy = Policy::current();
    let detail = exec_detail(ALIAS_PUSH);
    let blocked = gate::guard_with(dir.path(), AGENT, Tier::PushPr, &detail, &policy, &lookup);
    assert!(blocked.is_err());
    assert_eq!(escalated(&conn, &issue_id), Some(Tier::PushPr));
    approve(&mut conn, &issue_id);

    let pass = run(dir.path(), ALIAS_PUSH).unwrap();
    assert!(pass.covers_push(), "批准后这一次执行层不注入");
    let second = run(dir.path(), ALIAS_PUSH).unwrap();
    assert!(!second.covers_push(), "第二次执行层照常注入、拦下");
    let other = run(dir.path(), "git -c alias.p=push p origin dev").unwrap();
    assert!(!other.covers_push());
}
