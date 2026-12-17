use super::*;
use crate::commands::core_host::fake::FakeHost;
use crate::commands::scope_guard::SCOPE_STALE;
use crate::issues::model::Phase;

#[tokio::test]
async fn delete_ends_open_issue_and_restore_reopens_it() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    assert_eq!(seeded.phase, Phase::Open);
    let deleted = delete(&host, &host.token(), seeded.id.clone())
        .await
        .expect("delete");
    assert_eq!(deleted.id, seeded.id);
    assert_ne!(deleted.phase, Phase::Open);
    let restored = restore(&host, &host.token(), seeded.id.clone())
        .await
        .expect("restore");
    assert_eq!(restored.phase, Phase::Open);
}

#[tokio::test]
async fn stale_token_is_rejected_and_issue_is_untouched() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    let result = delete(&host, &host.stale_token(), seeded.id.clone()).await;
    assert_eq!(
        result.map(|r| r.id).map_err(|e| e.code),
        Err(SCOPE_STALE.to_string())
    );
    let stop_result = stop(&host, &host.stale_token(), seeded.id.clone(), "r".into()).await;
    assert_eq!(
        stop_result.map(|r| r.id).map_err(|e| e.code),
        Err(SCOPE_STALE.to_string())
    );
    let after = crate::commands::issue_view_core::detail(&host, seeded.id)
        .await
        .expect("detail");
    assert_eq!(after.issue.phase, Phase::Open);
}
