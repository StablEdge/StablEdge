use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tempfile::tempdir;

const JOIN: &str = "test.join";
const OPERATION: &str = "test_write";
const WRITERS: usize = 8;
/// 与 `conversations::thread_messages_save` 的冲突映射一致：同一错误码、同一 op 与标记。
const CONFLICT_OP: &str = "thread_messages_save.revision_conflict";
const CONFLICT_MARKER: &str = "THREAD_MESSAGES_REVISION_CONFLICT";

fn open(root: &Path) -> PooledUserDb {
    open_thread_conn(root, &root.join(crate::state::paths::CONVERSATIONS)).unwrap()
}

fn save(
    conn: &Connection,
    thread_id: &str,
    body: &str,
    expected: Option<i64>,
) -> CommandResult<i64> {
    thread_db::save_messages_if_revision(conn, thread_id, body, 1, expected)
        .map_err(|e| thread_err("test.db", e))?
        .ok_or_else(|| thread_err(CONFLICT_OP, std::io::Error::other(CONFLICT_MARKER)))
}

fn body(id: &str) -> String {
    serde_json::json!([{
        "id": id, "seqNo": 1, "createdAt": 1, "segType": "user", "content": id
    }])
    .to_string()
}

fn parsed(raw: &str) -> serde_json::Value {
    serde_json::from_str(raw).unwrap()
}

#[test]
fn same_root_passes_and_changed_root_is_stale() {
    let a = Path::new("users/a");
    assert!(ensure_same_root(a, a, OPERATION).is_ok());
    let error = ensure_same_root(a, Path::new("users/b"), OPERATION).unwrap_err();
    assert_eq!(error.code, SCOPE_STALE);
}

#[tokio::test]
async fn opening_does_not_wait_for_the_index_lock() {
    let root = tempdir().unwrap();
    let lock = tokio::sync::Mutex::new(());
    let _held = lock.lock().await;
    let conn = open_thread_conn_blocking(
        root.path().to_path_buf(),
        root.path().join(crate::state::paths::CONVERSATIONS),
        JOIN,
    )
    .await
    .unwrap();
    assert_eq!(thread_db::load_messages(&conn, "none").unwrap(), "[]");
}

#[tokio::test]
async fn failed_recheck_drops_the_connection_without_writing() {
    let root = tempdir().unwrap();
    let lock = tokio::sync::Mutex::new(());
    let called = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&called);
    let error = run_locked(
        open(root.path()),
        &lock,
        || ensure_same_root(Path::new("old"), Path::new("new"), OPERATION),
        JOIN,
        move |conn| {
            flag.store(true, Ordering::SeqCst);
            save(conn, "t", &body("m"), None)
        },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, SCOPE_STALE);
    assert!(!called.load(Ordering::SeqCst));
    let reader = open(root.path());
    assert!(thread_db::get_thread(&reader, "t").unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn concurrent_saves_with_connections_opened_outside_the_lock_all_land() {
    let root = tempdir().unwrap();
    // 先建好库：本用例关心的是写入互斥，不是首次迁移的并发。
    drop(open(root.path()));
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    let mut tasks = Vec::new();
    for index in 0..WRITERS {
        let root = root.path().to_path_buf();
        let lock = Arc::clone(&lock);
        tasks.push(tokio::spawn(async move {
            let conversations = root.join(crate::state::paths::CONVERSATIONS);
            let conn = open_thread_conn_blocking(root, conversations, JOIN).await?;
            let thread_id = format!("t{index}");
            let content = body(&thread_id);
            run_locked(
                conn,
                &lock,
                || Ok(()),
                JOIN,
                move |conn| save(conn, &thread_id, &content, None),
            )
            .await
        }));
    }
    for task in tasks {
        assert!(task.await.unwrap().unwrap() > 0);
    }
    let reader = open(root.path());
    for index in 0..WRITERS {
        let thread_id = format!("t{index}");
        assert_eq!(
            parsed(&thread_db::load_messages(&reader, &thread_id).unwrap()),
            parsed(&body(&thread_id))
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn revision_compare_and_swap_admits_exactly_one_writer() {
    let root = tempdir().unwrap();
    let base = save(&open(root.path()), "t", &body("base"), None).unwrap();
    let lock = Arc::new(tokio::sync::Mutex::new(()));
    let mut tasks = Vec::new();
    for index in 0..WRITERS {
        let root = root.path().to_path_buf();
        let lock = Arc::clone(&lock);
        tasks.push(tokio::spawn(async move {
            let conversations = root.join(crate::state::paths::CONVERSATIONS);
            let conn = open_thread_conn_blocking(root, conversations, JOIN).await?;
            let content = body(&format!("w{index}"));
            run_locked(
                conn,
                &lock,
                || Ok(()),
                JOIN,
                move |conn| save(conn, "t", &content, Some(base)),
            )
            .await
        }));
    }
    let mut saved = Vec::new();
    let mut conflicts = 0;
    for task in tasks {
        match task.await.unwrap() {
            Ok(revision) => saved.push(revision),
            Err(error) => {
                assert_eq!(error.code, super::super::types::codes::THREAD_OP_FAILED);
                assert!(
                    error.message.contains(CONFLICT_OP) && error.message.contains(CONFLICT_MARKER),
                    "unexpected error: {}",
                    error.message
                );
                conflicts += 1;
            }
        }
    }
    // revision 是单调值（不是 +1 计数器），只断言变大。
    assert_eq!(saved.len(), 1, "exactly one writer must win: {saved:?}");
    assert_eq!(conflicts, WRITERS - 1);
    assert!(saved[0] > base);
    let revision = crate::storage::db::thread_content::revision(&open(root.path()), "t").unwrap();
    assert_eq!(revision, saved[0]);
}
