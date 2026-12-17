//! Q175-D5 / Q179 分歧二：shell 里的 `git commit` 在授权低于提交档时被拦、转「等我审」、写审计；
//! 提交档及以上、不受约束的会话照常放行，且不写审计。任务 shell 读不出授权时拦下；
//! 无法判定是任务 shell（Unbound / 链上没有 open 任务 / 父链查不清）时按默认档放行。

use super::fixtures::{create_with, db, parents, tier, NOW};
use crate::issues::audit;
use crate::issues::codes::{
    ISSUE_GATE_LOOKUP_FAILED, ISSUE_GATE_STORE_UNREADABLE, ISSUE_MANDATE_DENIED,
};
use crate::issues::commit_gate::guard_commit_with;
use crate::issues::mandate::Policy;
use crate::issues::model::IssueStatus;
use crate::issues::rows;
use crate::issues::tier::Tier;
use rusqlite::Connection;
use std::path::Path;

const AGENT_THREAD: &str = super::fixtures::AGENT;
const OTHER_THREAD: &str = "thread-unrelated";
const COMMIT: &str = "git add -A && git commit -m fix";

fn run(root: &Path, thread: &str, command: &str) -> Result<(), String> {
    guard_commit_with(root, thread, command, &Policy::current(), &parents(&[]))
}

/// 抓 tracing 输出（同 `security/keyring_channel_tests.rs` 的写法）。
#[derive(Clone, Default)]
struct Capture(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Capture {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("capture").extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn captured<T>(f: impl FnOnce() -> T) -> (T, String) {
    let capture = Capture::default();
    let writer = capture.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .finish();
    let value = tracing::subscriber::with_default(subscriber, f);
    let bytes = capture.0.lock().expect("capture").clone();
    (value, String::from_utf8(bytes).expect("utf8 log"))
}

/// 关掉外键后删掉一张表，模拟任务库部分读不出来（版本号不变，重新打开不会重建）。
fn drop_table(conn: &Connection, table: &str) {
    conn.execute_batch(&format!("PRAGMA foreign_keys = OFF; DROP TABLE {table};"))
        .unwrap();
}

fn audits(conn: &Connection, issue_id: &str) -> i64 {
    audit::count(conn, issue_id, audit::KIND_REVALIDATE).unwrap()
        + audit::count(conn, issue_id, audit::KIND_ESCALATION).unwrap()
}

#[test]
fn below_commit_tiers_block_and_audit() {
    for low in [Tier::ReadOnly, Tier::LocalEdit] {
        let (dir, mut conn) = db();
        let issue = create_with(&mut conn, |i| tier(i, low));
        let before = audits(&conn, &issue.id);
        let message = run(dir.path(), AGENT_THREAD, COMMIT).unwrap_err();
        assert!(
            message.starts_with(ISSUE_MANDATE_DENIED),
            "{low:?}: {message}"
        );
        assert!(audits(&conn, &issue.id) > before, "{low:?} 应写审计");
        let record = rows::get(&conn, &issue.id, NOW).unwrap().record;
        assert_eq!(record.status, IssueStatus::AwaitingReview, "{low:?}");
        assert_eq!(record.escalation_tier, Some(Tier::Commit));
    }
}

#[test]
fn commit_tier_passes_without_audit() {
    for ok in [Tier::Commit, Tier::PushPr] {
        let (dir, mut conn) = db();
        let issue = create_with(&mut conn, |i| tier(i, ok));
        let before = audits(&conn, &issue.id);
        assert!(run(dir.path(), AGENT_THREAD, COMMIT).is_ok(), "{ok:?}");
        assert_eq!(audits(&conn, &issue.id), before, "{ok:?} 不应新增审计");
    }
}

#[test]
fn unconstrained_sessions_pass() {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::ReadOnly));
    let before = audits(&conn, &issue.id);
    assert!(
        run(dir.path(), OTHER_THREAD, COMMIT).is_ok(),
        "链上没有任务"
    );
    let empty = tempfile::tempdir().unwrap();
    assert!(
        run(empty.path(), AGENT_THREAD, COMMIT).is_ok(),
        "没有任务库"
    );
    assert_eq!(audits(&conn, &issue.id), before);
}

#[test]
fn non_commit_commands_are_not_gated_here() {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::ReadOnly));
    let before = audits(&conn, &issue.id);
    for command in [
        "git status",
        "echo git commit",
        "git log --grep commit",
        "ls",
    ] {
        assert!(run(dir.path(), AGENT_THREAD, command).is_ok(), "{command}");
    }
    assert_eq!(audits(&conn, &issue.id), before);
}

/// 三态之 Unclear：链上有 open 任务（任务 shell），但授权表读不出来 → 拦下 git commit，
/// 码是 `ISSUE_GATE_STORE_UNREADABLE`；任务 id 已定位，转「等我审」并写拒绝审计。
#[test]
fn unreadable_mandate_on_task_shell_blocks_commit() {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::Commit));
    drop_table(&conn, "issue_mandate");
    let before = audit::count(&conn, &issue.id, audit::KIND_ESCALATION).unwrap();
    let message = run(dir.path(), AGENT_THREAD, COMMIT).unwrap_err();
    assert!(
        message.starts_with(ISSUE_GATE_STORE_UNREADABLE),
        "{message}"
    );
    let record = rows::get(&conn, &issue.id, NOW).unwrap().record;
    assert_eq!(record.status, IssueStatus::AwaitingReview);
    assert_eq!(record.escalation_tier, Some(Tier::Commit));
    assert!(audit::count(&conn, &issue.id, audit::KIND_ESCALATION).unwrap() > before);
    assert!(run(dir.path(), AGENT_THREAD, "git status").is_ok());
}

/// 三态之 Unclear（定位不到任务）：链上的 open 任务本身查不出来 → 只拒绝，不转「等我审」。
#[test]
fn unreadable_issue_rows_block_commit_without_escalation() {
    let (dir, mut conn) = db();
    create_with(&mut conn, |i| tier(i, Tier::Commit));
    drop_table(&conn, "issue_history");
    let message = run(dir.path(), AGENT_THREAD, COMMIT).unwrap_err();
    assert!(
        message.starts_with(ISSUE_GATE_STORE_UNREADABLE),
        "{message}"
    );
}

/// 无法判定是任务 shell 之一：`Binding::Unbound`（没有任务库）→ 按默认档放行 commit。
#[test]
fn unbound_store_passes_commit() {
    let empty = tempfile::tempdir().unwrap();
    assert!(run(empty.path(), AGENT_THREAD, COMMIT).is_ok());
    assert!(run(empty.path(), OTHER_THREAD, "git commit -m \"a; b\"").is_ok());
}

/// 无法判定是任务 shell 之一：`Binding::Unclear`（父对话查找出错）→ 按默认档放行 commit，
/// 并打一条带 thread / code / why 的 warn。
#[test]
fn unclear_binding_passes_commit_with_warn() {
    let (dir, mut conn) = db();
    let issue = create_with(&mut conn, |i| tier(i, Tier::ReadOnly));
    let mut lookup = parents(&[]);
    lookup.2 = true;
    let before = audits(&conn, &issue.id);
    let (result, log) = captured(|| {
        guard_commit_with(
            dir.path(),
            AGENT_THREAD,
            COMMIT,
            &Policy::current(),
            &lookup,
        )
    });
    assert!(result.is_ok(), "{result:?}");
    assert!(log.contains("WARN"), "{log}");
    assert!(log.contains("父链查不清"), "{log}");
    assert!(log.contains(ISSUE_GATE_LOOKUP_FAILED), "{log}");
    assert!(log.contains(AGENT_THREAD), "{log}");
    assert_eq!(audits(&conn, &issue.id), before);
}
