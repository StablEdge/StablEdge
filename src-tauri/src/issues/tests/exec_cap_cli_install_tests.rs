//! Q359：`cli_install` 执行封顶类别。未放开的外部会话拒绝、放开后放行、本人会话放行。

use super::exec_cap_tests::{constrained_users, external_issue, release};
use super::fixtures::{db, AGENT};
use crate::issues::codes::ISSUE_EXEC_CAP_DENIED;
use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};

const UNRELATED: &str = "thread-unrelated";

#[test]
fn cli_install_wire_value_is_stable() {
    assert_eq!(ExecCategory::CliInstall.as_str(), "cli_install");
    assert_eq!(
        ExecCategory::parse("cli_install"),
        Some(ExecCategory::CliInstall)
    );
    assert_eq!(ExecCategory::ALL.len(), 15);
}

#[tokio::test]
async fn cli_install_is_denied_until_released() {
    let (dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    constrained_users(dir.path());
    let root = dir.path().to_path_buf();
    let guard = |thread: &str| {
        exec_cap::guard(
            root.clone(),
            Some(thread.to_owned()),
            ExecOrigin::Agent,
            ExecCategory::CliInstall,
        )
    };
    let denied = guard(AGENT).await.unwrap_err();
    assert_eq!(denied.code, ISSUE_EXEC_CAP_DENIED);
    assert!(denied.message.contains("cli_install"));
    release(&conn, &intake_id, &issue_id);
    assert!(guard(AGENT).await.is_ok(), "released: cap lets it through");
    assert!(guard(UNRELATED).await.is_ok(), "own session is free");
}
