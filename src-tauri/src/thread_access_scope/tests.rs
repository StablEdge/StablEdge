//! 对话访问范围宿主状态：写入规则、存储事务、读路径不建库不建表、读失败不放宽、
//! 删对话清行、只认真实对话、账号之间不串。分叉继承在 `tests/inherit.rs`。
mod inherit;

use rusqlite::OptionalExtension;

use super::effective::{lookup, with_cache_at, Lookup};
use super::write::{
    apply_at, forget_at, next_scope, require_thread, Change, WriteError, WriteOp, WriteRequest,
};
use super::*;
use crate::storage::db::{open_user_db, USER_DB_FILE};

const NOW: i64 = 1_000_000;
const TABLE: &str = "thread_access_scope_state";

/// 一个建好库、有 `t1` / `t2` 两个对话的账号目录。
fn temp_root() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for id in ["t1", "t2"] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', 0)",
            [id],
        )
        .unwrap();
    }
    dir
}

fn request(thread_id: &str, op: WriteOp) -> WriteRequest {
    WriteRequest {
        thread_id: thread_id.to_owned(),
        op,
    }
}

fn set(root: &Path, thread_id: &str, scope: ScopeValue, global: ScopeValue) -> Change {
    apply_at(root, &request(thread_id, WriteOp::Set(scope)), global, NOW).unwrap()
}

fn table_exists(root: &Path) -> bool {
    open_user_db(root)
        .unwrap()
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [TABLE],
            |_| Ok(()),
        )
        .optional()
        .unwrap()
        .is_some()
}

#[test]
fn setting_the_global_value_clears_the_override() {
    use ScopeValue::{Full, Restricted};
    let set = |scope, global| next_scope(&WriteOp::Set(scope), None, global);
    assert_eq!(set(Full, Full), None);
    assert_eq!(set(Restricted, Restricted), None);
    assert_eq!(set(Full, Restricted), Some(Full));
    assert_eq!(set(Restricted, Full), Some(Restricted));
}

#[test]
fn override_wins_over_global_and_unreadable_state_fails_closed() {
    use ScopeValue::{Full, Restricted};
    assert_eq!(Lookup::Thread(Full).resolve(Restricted), Full);
    assert_eq!(Lookup::Thread(Restricted).resolve(Full), Restricted);
    assert_eq!(Lookup::FollowGlobal.resolve(Full), Full);
    assert_eq!(Lookup::FollowGlobal.resolve(Restricted), Restricted);
    // 读不出来：全局是全局模式也按受限。
    assert_eq!(Lookup::Unavailable.resolve(Full), Restricted);
}

#[test]
fn set_round_trips_and_bumps_revision() {
    let dir = temp_root();
    let root = dir.path();
    let change = set(root, "t1", ScopeValue::Full, ScopeValue::Restricted);
    assert_eq!(
        change.view,
        StateView {
            scope: ScopeValue::Full,
            source: Source::Thread,
            revision: 1
        }
    );
    assert_eq!(
        change.payload,
        Some(ThreadAccessScopeChangedPayload {
            revision: 1,
            reason: Reason::Set,
            conversation_id: "t1".into(),
            scope: Some(ScopeValue::Full),
        })
    );
    assert_eq!(lookup(root, "t1"), Lookup::Thread(ScopeValue::Full));
    assert_eq!(lookup(root, "t2"), Lookup::FollowGlobal);
    let loaded = store::load(root).unwrap();
    assert_eq!(loaded.revision, 1);
    assert_eq!(loaded.rows["t1"].scope, ScopeValue::Full);

    // 同样的值再设一次：不写库、不加 revision、不广播。
    let again = set(root, "t1", ScopeValue::Full, ScopeValue::Restricted);
    assert_eq!(again.payload, None);
    assert_eq!(again.view.revision, 1);

    // 设回与全局相同的值：删行，回到跟随全局。
    let back = set(root, "t1", ScopeValue::Restricted, ScopeValue::Restricted);
    assert_eq!(
        back.view,
        StateView {
            scope: ScopeValue::Restricted,
            source: Source::Global,
            revision: 2
        }
    );
    assert_eq!(back.payload.unwrap().scope, None);
    assert!(store::load(root).unwrap().rows.is_empty());
    assert_eq!(lookup(root, "t1"), Lookup::FollowGlobal);
}

#[test]
fn override_stays_when_the_global_value_changes() {
    let dir = temp_root();
    let root = dir.path();
    set(root, "t1", ScopeValue::Full, ScopeValue::Restricted);
    // 之后全局改成全局模式、又改回受限：这一行都不动。
    for global in [ScopeValue::Full, ScopeValue::Restricted] {
        let view = with_cache_at(root, |cache| cache.view("t1", global)).unwrap();
        assert_eq!(
            (view.scope, view.source),
            (ScopeValue::Full, Source::Thread)
        );
    }
    assert_eq!(store::load(root).unwrap().rows.len(), 1);
}

#[test]
fn reading_never_creates_the_database_or_the_table() {
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(lookup(empty.path(), "t1"), Lookup::FollowGlobal);
    assert_eq!(forget_at(empty.path(), "t1"), None);
    assert!(!empty.path().join(USER_DB_FILE).exists());

    let dir = temp_root();
    let root = dir.path();
    assert_eq!(lookup(root, "t1"), Lookup::FollowGlobal);
    assert_eq!(snapshot_at(root).unwrap().entries, Vec::new());
    assert_eq!(forget_at(root, "t1"), None);
    assert!(!table_exists(root));
}

#[test]
fn unreadable_state_is_unavailable_and_refuses_writes() {
    let dir = temp_root();
    let root = dir.path();
    // 表在、结构不对：读会真的失败（不是「没有表」）。
    open_user_db(root)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TABLE {TABLE} (thread_id TEXT PRIMARY KEY);"
        ))
        .unwrap();
    assert_eq!(lookup(root, "t1"), Lookup::Unavailable);
    // 节流期内再问还是读不出来，不会被当成「没有覆盖」。
    assert_eq!(lookup(root, "t1"), Lookup::Unavailable);
    assert_eq!(snapshot_at(root), None);
    let refused = apply_at(
        root,
        &request("t1", WriteOp::Set(ScopeValue::Full)),
        ScopeValue::Restricted,
        NOW,
    );
    assert!(matches!(refused, Err(WriteError::Storage(_))));
}

#[test]
fn unknown_stored_value_reads_as_restricted() {
    let dir = temp_root();
    let root = dir.path();
    let row = Row {
        scope: ScopeValue::Full,
        updated_at: NOW,
    };
    store::apply(root, "t1", Some(row)).unwrap();
    open_user_db(root)
        .unwrap()
        .execute(&format!("UPDATE {TABLE} SET scope = 'everything'"), [])
        .unwrap();
    assert_eq!(
        store::load(root).unwrap().rows["t1"].scope,
        ScopeValue::Restricted
    );
    assert_eq!(lookup(root, "t1"), Lookup::Thread(ScopeValue::Restricted));
}

#[test]
fn deleting_a_thread_clears_its_row() {
    let dir = temp_root();
    let root = dir.path();
    set(root, "t1", ScopeValue::Full, ScopeValue::Restricted);
    assert_eq!(
        forget_at(root, "t1"),
        Some(ThreadAccessScopeChangedPayload {
            revision: 2,
            reason: Reason::ThreadDeleted,
            conversation_id: "t1".into(),
            scope: None,
        })
    );
    assert_eq!(lookup(root, "t1"), Lookup::FollowGlobal);
    assert!(store::load(root).unwrap().rows.is_empty());
    // 没有行可删：不加 revision、不广播。
    assert_eq!(forget_at(root, "t1"), None);
    assert_eq!(store::load(root).unwrap().revision, 2);
}

#[test]
fn only_real_existing_threads_are_accepted() {
    let dir = temp_root();
    let root = dir.path();
    assert_eq!(require_thread(root, "t1"), Ok(()));
    for rejected in ["gone", "", crate::thread_safety::DRAFT_KEY, "t1\nt2"] {
        assert_eq!(
            require_thread(root, rejected),
            Err(WriteError::NotFound),
            "{rejected:?}"
        );
    }
}

#[test]
fn snapshot_lists_overrides_newest_first() {
    let dir = temp_root();
    let root = dir.path();
    for (id, at) in [("t1", NOW), ("t2", NOW + 1)] {
        let op = WriteOp::Set(ScopeValue::Full);
        apply_at(root, &request(id, op), ScopeValue::Restricted, at).unwrap();
    }
    let snapshot = snapshot_at(root).unwrap();
    assert_eq!(snapshot.revision, 2);
    let ids: Vec<&str> = snapshot
        .entries
        .iter()
        .map(|entry| entry.conversation_id.as_str())
        .collect();
    assert_eq!(ids, ["t2", "t1"]);
}

#[test]
fn overrides_do_not_leak_between_accounts() {
    let (first, second) = (temp_root(), temp_root());
    set(first.path(), "t1", ScopeValue::Full, ScopeValue::Restricted);
    assert_eq!(lookup(second.path(), "t1"), Lookup::FollowGlobal);
    assert_eq!(lookup(first.path(), "t1"), Lookup::Thread(ScopeValue::Full));
}
