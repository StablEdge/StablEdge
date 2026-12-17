//! Q400：外部任务会话永久不能安装 CLI。preview 与 commit 两条路由都先走
//! `routes::install_approval_gate::cli_origin_denied`（commit 在 `exec_cap::guard` 之前）；
//! 被拒时不签发预览票据、不消费已有票据。执行封顶已放开的外部会话照样被拒。

use super::exec_cap_tests::{assert_derived_cap, constrained_users, external_issue, release};
use super::fixtures::{db, AGENT};
use crate::cli::codes::LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED;
use crate::cli::install::dto::{CliInstallCommitResponse, CliInstallPreviewResponse};
use crate::cli::install::package::InstallMode;
use crate::cli::install::token::{CliInstallTokenStore, PendingInstall};
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::exec_cap::{self, ExecCap, ExecCategory, ExecOrigin};
use crate::issues::external_gate::gate_thread;
use crate::security::server::routes::install_approval_gate::cli_origin_denied;
use std::path::Path;

const UNRELATED: &str = "thread-unrelated";
const GHOST: &str = "thread-not-in-user-db";

fn pending() -> PendingInstall {
    PendingInstall {
        name: "rg".into(),
        mode: InstallMode::Winget,
        package: "BurntSushi.ripgrep.MSVC".into(),
        program: "C:\\winget.exe".into(),
        args: vec!["install".into()],
    }
}

/// 按路由的顺序：先推导会话（`gate_thread_id` 优先），来源被拒就直接回 preview 的 error 形态。
async fn preview_denied(root: &Path, gate: Option<&str>, thread: &str) -> bool {
    let thread = gate_thread(gate.map(str::to_owned), thread);
    match cli_origin_denied(root.to_path_buf(), thread).await {
        Some(error) => {
            let response: CliInstallPreviewResponse = error.into();
            match response {
                CliInstallPreviewResponse::Error { error_code, .. } => {
                    assert_eq!(error_code, LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED)
                }
                other => panic!("denied preview must be an error, got {other:?}"),
            }
            true
        }
        None => false,
    }
}

/// preview 被拒：票据表里没有任何签发。
async fn assert_preview_denied_without_token(root: &Path, gate: Option<&str>, thread: &str) {
    let tokens = CliInstallTokenStore::new();
    assert!(preview_denied(root, gate, thread).await, "{thread}");
    assert!(tokens.is_empty(), "no preview token is issued");
}

/// commit 兜底：已有的预览票据不被消费，响应是专用码。
async fn assert_commit_denied_keeps_token(root: &Path, thread: &str) {
    let tokens = CliInstallTokenStore::new();
    let token = tokens.issue_with_risk(thread, pending(), Vec::new());
    let denied = cli_origin_denied(root.to_path_buf(), gate_thread(None, thread))
        .await
        .expect("external commit must be denied");
    match CliInstallCommitResponse::failed(denied, false) {
        CliInstallCommitResponse::Error { error_code, .. } => {
            assert_eq!(error_code, LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED)
        }
        other => panic!("denied commit must be an error, got {other:?}"),
    }
    assert!(tokens.contains(&token), "preview token is not redeemed");
    assert_eq!(tokens.len(), 1);
}

#[tokio::test]
async fn capped_external_session_preview_and_commit_are_denied() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert_derived_cap(dir.path(), AGENT, ExecCap::NoExec);
    assert_preview_denied_without_token(dir.path(), None, AGENT).await;
    assert_commit_denied_keeps_token(dir.path(), AGENT).await;
}

#[tokio::test]
async fn released_external_session_is_still_denied() {
    let (dir, mut issues) = db();
    let (intake_id, issue_id) = external_issue(&mut issues);
    constrained_users(dir.path());
    release(&issues, &intake_id, &issue_id);
    assert_derived_cap(dir.path(), AGENT, ExecCap::LocalEdit);
    let guard = exec_cap::guard(
        dir.path().to_path_buf(),
        Some(AGENT.to_owned()),
        ExecOrigin::Agent,
        ExecCategory::CliInstall,
    )
    .await;
    assert!(
        guard.is_ok(),
        "released: exec cap itself lets cli_install through"
    );
    assert_preview_denied_without_token(dir.path(), None, AGENT).await;
    assert_commit_denied_keeps_token(dir.path(), AGENT).await;
}

#[tokio::test]
async fn gate_thread_id_is_used_for_the_origin() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert_preview_denied_without_token(dir.path(), Some(AGENT), UNRELATED).await;
    assert!(!preview_denied(dir.path(), Some(UNRELATED), AGENT).await);
}

#[tokio::test]
async fn thread_missing_from_user_db_is_external() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert_preview_denied_without_token(dir.path(), None, GHOST).await;
    assert_commit_denied_keeps_token(dir.path(), GHOST).await;
}

#[tokio::test]
async fn blank_thread_is_external() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert_eq!(gate_thread(None, "  "), None);
    assert_preview_denied_without_token(dir.path(), Some(""), "  ").await;
}

#[tokio::test]
async fn derivation_failure_is_denied() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    assert_preview_denied_without_token(dir.path(), None, AGENT).await;
    assert_commit_denied_keeps_token(dir.path(), AGENT).await;
}

#[tokio::test]
async fn own_free_session_passes() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert!(!preview_denied(dir.path(), None, UNRELATED).await);
    let no_store = tempfile::tempdir().unwrap();
    assert!(!preview_denied(no_store.path(), None, AGENT).await);
}
