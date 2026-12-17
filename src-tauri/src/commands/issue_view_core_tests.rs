//! 只读核心没有作用域拒绝路径（不拿写守卫）；这里钉读出来的数据与空库时的口径。

use super::*;
use crate::commands::core_host::fake::FakeHost;

#[tokio::test]
async fn list_inbox_and_detail_read_seeded_issue() {
    let host = FakeHost::new();
    let seeded = host.seed_issue();
    let all = list(&host, false).await.expect("list");
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].id, seeded.id);
    let open = list(&host, true).await.expect("open list");
    assert_eq!(open.len(), 1);
    inbox(&host).await.expect("inbox");
    let found = detail(&host, seeded.id.clone()).await.expect("detail");
    assert_eq!(found.issue.id, seeded.id);
    let records = dispatch_records(&host, Some(seeded.id))
        .await
        .expect("records");
    assert!(records.is_empty());
}

#[tokio::test]
async fn ext_audit_pending_is_zero_without_issue_db() {
    let host = FakeHost::new();
    let counts = ext_audit_pending(&host).await.expect("counts");
    assert_eq!(counts, IssueExtAuditPendingCount::default());
}

#[tokio::test]
async fn detail_of_missing_issue_is_an_error() {
    let host = FakeHost::new();
    host.seed_issue();
    assert!(detail(&host, "missing".into()).await.is_err());
}
