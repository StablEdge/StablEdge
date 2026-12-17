use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use crate::storage::db::{
    open_user_db, runtime_set, workspace_upsert, WorkspaceRow, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
};
use std::path::{Path, PathBuf};
use std::sync::Arc;

fn scope(user_id: &str, user_root: PathBuf) -> Arc<AccountScope> {
    Arc::new(AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant".into(),
        user_id: user_id.into(),
        user_hash: format!("hash-{user_id}"),
        user_root,
        ..Default::default()
    }))
}

fn manager(root: &Path) -> TerminalSessionManager {
    TerminalSessionManager::new(root.to_path_buf(), scope("user-a", root.to_path_buf()))
}

/// Shell integration markers only exist in the raw byte stream; agent-facing text strips them.
async fn wait_raw(mgr: &TerminalSessionManager, shell_id: &str, needle: &str) -> Option<u64> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while std::time::Instant::now() < deadline {
        let chunk = mgr.read_chunk(shell_id, 0).await.unwrap();
        let raw = STANDARD.decode(chunk.data_base64).unwrap();
        if String::from_utf8_lossy(&raw).contains(needle) {
            return Some(chunk.cursor);
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    None
}

#[tokio::test]
async fn powershell_emits_history_shell_integration_marker() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: "echo ps_marker".into(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create powershell session");
    let result = mgr
        .wait(&info.shell_id, 10, Some("ps_marker"), 0)
        .await
        .expect("wait powershell output");
    assert!(result.matched);
    assert!(wait_raw(&mgr, &info.shell_id, "\u{1b}]633;E;stabledge;")
        .await
        .is_some());
    assert!(!result.output_delta.contains("633;"));
    mgr.kill(&info.shell_id, TerminalOwner::User).await.unwrap();
}

#[tokio::test]
async fn powershell_up_arrow_recalls_preloaded_workspace_history() {
    let user_root = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_upsert(
        &conn,
        &WorkspaceRow {
            uuid: "workspace-history".into(),
            path: workspace.path().to_path_buf(),
            name: "history".into(),
            created_at: "1".into(),
            last_opened_at: "1".into(),
            is_pinned: false,
            kind: "local".into(),
            ssh_profile_id: None,
            sort_order: None,
            archived_at: None,
        },
    )
    .unwrap();
    runtime_set(
        &conn,
        RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
        "workspace-history",
    )
    .unwrap();
    drop(conn);
    history::record(
        user_root.path(),
        history::RecordTerminalCommand {
            shell_id: "previous",
            command: "echo preloaded_history_marker",
            cwd: &workspace.path().to_string_lossy(),
            exit_code: Some(0),
        },
    )
    .unwrap();

    let mgr = TerminalSessionManager::new(
        user_root.path().to_path_buf(),
        scope("user-history", user_root.path().to_path_buf()),
    );
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            shell_command_line: None,
            command: String::new(),
            cwd: workspace.path().to_path_buf(),
            remote: None,
        })
        .await
        .unwrap();
    let prompt_cursor = wait_raw(&mgr, &info.shell_id, "\u{1b}]633;H;stabledge")
        .await
        .expect("history preload marker should be emitted");
    mgr.write(&info.shell_id, "\u{1b}[A\r", TerminalOwner::User)
        .await
        .unwrap();
    let recalled = mgr
        .wait(
            &info.shell_id,
            10,
            Some("preloaded_history_marker"),
            prompt_cursor,
        )
        .await
        .unwrap();
    assert!(
        recalled.matched,
        "up arrow should recall persisted history, output={:?}",
        recalled.output_delta
    );
    mgr.kill(&info.shell_id, TerminalOwner::User).await.unwrap();
}
