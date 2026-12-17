//! `get` 要补拉 UB 关系快照、收整份 `AppState`，这里测泛型的 [`read`] 与三个写操作。

use super::*;
use crate::commands::core_host::fake::FakeHost;
use crate::commands::scope_guard::SCOPE_STALE;

#[tokio::test]
async fn read_reports_manual_issue_as_not_external() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    let state = read(&host, seeded.id.clone()).await.expect("read");
    assert_eq!(state.issue_id, seeded.id);
    assert!(!state.external);
}

#[tokio::test]
async fn writes_with_stale_token_are_rejected() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    for result in [
        release(&host, &host.stale_token(), seeded.id.clone()).await,
        revoke(&host, &host.stale_token(), seeded.id.clone()).await,
        clear(&host, &host.stale_token(), seeded.id.clone()).await,
    ] {
        assert_eq!(
            result.map(|s| s.issue_id).map_err(|e| e.code),
            Err(SCOPE_STALE.to_string())
        );
    }
}

#[test]
fn op_names_follow_gui_commands() {
    assert_eq!(ops::RELEASE, "issue_exec_cap_release");
    assert_eq!(ops::REVOKE, "issue_exec_cap_revoke");
    assert_eq!(ops::CLEAR, "issue_exec_cap_clear");
}
