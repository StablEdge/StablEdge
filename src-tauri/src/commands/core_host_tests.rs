use super::fake::FakeHost;
use super::*;
use crate::commands::scope_guard::SCOPE_STALE;
use crate::issues::{rows, store};
use std::sync::atomic::{AtomicBool, Ordering};

const OP: &str = "core_host_test";

#[tokio::test]
async fn guarded_runs_with_current_token() {
    let host = FakeHost::new();
    let value = guarded(&host, &host.token(), OP, async { Ok(7) }).await;
    assert_eq!(value.map_err(|e| e.code), Ok(7));
}

#[tokio::test]
async fn guarded_rejects_stale_token_without_running() {
    let host = FakeHost::new();
    let ran = AtomicBool::new(false);
    let result = guarded(&host, &host.stale_token(), OP, async {
        ran.store(true, Ordering::SeqCst);
        Ok(())
    })
    .await;
    assert_eq!(result.map_err(|e| e.code), Err(SCOPE_STALE.to_string()));
    assert!(!ran.load(Ordering::SeqCst));
}

#[tokio::test]
async fn issue_write_returns_record_and_stale_token_is_rejected() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    let id = seeded.id.clone();
    let read = issue_write(&host, &host.token(), OP, move |conn, _| {
        Ok(rows::get(conn, &id, store::now_ms())?.record)
    })
    .await
    .expect("write");
    assert_eq!(read.id, seeded.id);

    let id = seeded.id.clone();
    let stale = issue_write(&host, &host.stale_token(), OP, move |conn, _| {
        Ok(rows::get(conn, &id, store::now_ms())?.record)
    })
    .await;
    assert_eq!(
        stale.map(|r| r.id).map_err(|e| e.code),
        Err(SCOPE_STALE.to_string())
    );
}
