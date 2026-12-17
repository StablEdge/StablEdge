//! Gateway fail-closed：归属查不清或任务库读不了时，按默认档只放行到本地提交，
//! 推送 / 开 PR / 合并一律拒绝，每种原因一个错误码；没带 thread、没有任务库照常放行。

use super::fixtures::*;
use crate::issues::codes::{
    ISSUE_GATE_CHAIN_INVALID, ISSUE_GATE_LOOKUP_FAILED, ISSUE_GATE_PARENT_MISSING,
    ISSUE_GATE_STORE_UNREADABLE, ISSUE_GATE_THREAD_UNKNOWN, ISSUE_MANDATE_DENIED,
};
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::gate;
use crate::issues::mandate::Policy;
use crate::issues::owner::{owner_chain_strict, ChainFault, Hop, HostParents, ParentLookup};
use crate::issues::tier::Tier;
use std::path::Path;

const GHOST: &str = "thread-ghost";
const CHILD: &str = "subagent-child";
const PLAIN: &str = "thread-plain";

fn run(root: &Path, thread: &str, tier: Tier, lookup: &Parents) -> Result<(), String> {
    gate::guard_with(root, thread, tier, "git push", &Policy::current(), lookup)
}

fn assert_denied_with(result: Result<(), String>, code: &str) {
    let message = result.expect_err("越档动作应被拒");
    assert!(
        message.starts_with(code),
        "错误码应为 {code}，实际：{message}"
    );
}

/// 建好任务库（有一条派给 AGENT 的任务），返回目录。
fn with_store() -> tempfile::TempDir {
    let (dir, mut conn) = db();
    create(&mut conn);
    dir
}

fn unknown(threads: &[&str], pairs: &[(&str, &str)]) -> Parents {
    let mut lookup = parents(pairs);
    lookup.1 = threads.iter().map(|t| (*t).to_owned()).collect();
    lookup
}

#[test]
fn missing_parent_denies_push_but_allows_commit() {
    let dir = with_store();
    let lookup = unknown(&[GHOST], &[(CHILD, GHOST)]);
    assert_denied_with(
        run(dir.path(), CHILD, Tier::PushPr, &lookup),
        ISSUE_GATE_PARENT_MISSING,
    );
    assert_denied_with(
        run(dir.path(), CHILD, Tier::Merge, &lookup),
        ISSUE_GATE_PARENT_MISSING,
    );
    assert!(run(dir.path(), CHILD, Tier::Commit, &lookup).is_ok());
}

#[test]
fn unknown_thread_denies_push() {
    let dir = with_store();
    let lookup = unknown(&[GHOST], &[]);
    assert_denied_with(
        run(dir.path(), GHOST, Tier::PushPr, &lookup),
        ISSUE_GATE_THREAD_UNKNOWN,
    );
    assert!(run(dir.path(), GHOST, Tier::LocalEdit, &lookup).is_ok());
}

#[test]
fn looping_chain_denies_push() {
    let dir = with_store();
    let lookup = parents(&[("a", "b"), ("b", "a")]);
    assert_denied_with(
        run(dir.path(), "a", Tier::PushPr, &lookup),
        ISSUE_GATE_CHAIN_INVALID,
    );
}

#[test]
fn too_deep_chain_denies_push() {
    let dir = with_store();
    let lookup = parents(&[("t0", "t1"), ("t1", "t2"), ("t2", "t3"), ("t3", "t4")]);
    assert_denied_with(
        run(dir.path(), "t0", Tier::PushPr, &lookup),
        ISSUE_GATE_CHAIN_INVALID,
    );
}

#[test]
fn lookup_failure_denies_push() {
    let dir = with_store();
    let mut lookup = parents(&[]);
    lookup.2 = true;
    assert_denied_with(
        run(dir.path(), PLAIN, Tier::PushPr, &lookup),
        ISSUE_GATE_LOOKUP_FAILED,
    );
}

#[test]
fn unreadable_store_denies_push() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join(ISSUES_DB_FILE),
        b"FAKE-MARKER-1 not a database",
    )
    .unwrap();
    let lookup = parents(&[]);
    assert_denied_with(
        run(dir.path(), PLAIN, Tier::PushPr, &lookup),
        ISSUE_GATE_STORE_UNREADABLE,
    );
    assert!(run(dir.path(), PLAIN, Tier::Commit, &lookup).is_ok());
}

#[test]
fn no_issue_store_passes_even_for_unknown_thread() {
    let dir = tempfile::tempdir().unwrap();
    let lookup = unknown(&[GHOST], &[]);
    assert!(run(dir.path(), GHOST, Tier::PushPr, &lookup).is_ok());
}

#[tokio::test]
async fn missing_thread_id_passes() {
    let dir = with_store();
    let root = dir.path().to_path_buf();
    assert!(
        gate::guard(root.clone(), None, Tier::PushPr, "git push".into())
            .await
            .is_ok()
    );
    assert!(
        gate::guard(root, Some("  ".into()), Tier::Merge, "merge".into())
            .await
            .is_ok()
    );
}

#[test]
fn known_thread_without_issue_passes() {
    let dir = with_store();
    assert!(run(dir.path(), PLAIN, Tier::PushPr, &parents(&[])).is_ok());
}

#[test]
fn known_chain_still_uses_mandate() {
    let dir = with_store();
    let lookup = parents(&[(CHILD, AGENT)]);
    let message = run(dir.path(), CHILD, Tier::PushPr, &lookup).unwrap_err();
    assert!(message.starts_with(ISSUE_MANDATE_DENIED), "{message}");
    assert!(run(dir.path(), CHILD, Tier::Commit, &lookup).is_ok());
}

#[test]
fn strict_chain_reports_each_fault() {
    assert_eq!(
        owner_chain_strict(CHILD, &parents(&[(CHILD, AGENT)])),
        Ok(vec![CHILD.to_owned(), AGENT.to_owned()])
    );
    assert_eq!(
        owner_chain_strict(GHOST, &unknown(&[GHOST], &[])),
        Err(ChainFault::ThreadUnknown)
    );
    assert_eq!(
        owner_chain_strict(CHILD, &unknown(&[GHOST], &[(CHILD, GHOST)])),
        Err(ChainFault::ParentMissing)
    );
    for fault in [
        ChainFault::ThreadUnknown,
        ChainFault::ParentMissing,
        ChainFault::ChainInvalid,
        ChainFault::LookupFailed,
    ] {
        assert!(fault.code().starts_with("ISSUE_GATE_"));
    }
}

#[test]
fn host_parents_reads_user_db() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::storage::db::open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
        [PLAIN],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO subagent_instance (parent_thread_id, instance_id, agent_name, capability,
         child_thread_id, created_at, updated_at) VALUES (?1, 'i1', 'a', 'c', ?2, 1, 1)",
        [PLAIN, CHILD],
    )
    .unwrap();
    let host = HostParents {
        user_db: Some(&conn),
    };
    assert_eq!(host.hop(PLAIN), Ok(Hop::Root));
    assert_eq!(host.hop(CHILD), Ok(Hop::Parent(PLAIN.to_owned())));
    assert_eq!(host.hop(GHOST), Ok(Hop::Unknown));
    assert_eq!(host.hop("worktree-unregistered"), Ok(Hop::Unknown));
    let closed = HostParents { user_db: None };
    assert!(closed.hop(PLAIN).is_err());
}
