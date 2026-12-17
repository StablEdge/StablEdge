use super::*;
use crate::commands::core_host::fake::FakeHost;
use crate::commands::scope_guard::SCOPE_STALE;

#[tokio::test]
async fn manual_issue_has_a_view_and_nothing_needs_attention() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    let view = get(&host, seeded.id.clone()).await.expect("view");
    assert_eq!(view.issue_id, seeded.id);
    assert!(view.identity.is_none());
    assert!(attention(&host).await.expect("attention").is_empty());
}

#[tokio::test]
async fn writes_with_stale_token_are_rejected() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    let stale = host.stale_token();
    for result in [
        open(&host, &stale, seeded.id.clone()).await,
        send(&host, &stale, "effect".into(), "body".into()).await,
        skip(&host, &stale, "effect".into()).await,
        retry(&host, &stale, "effect".into()).await,
    ] {
        assert_eq!(
            result.map(|v| v.issue_id).map_err(|e| e.code),
            Err(SCOPE_STALE.to_string())
        );
    }
}
