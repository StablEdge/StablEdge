use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// `bash_history_session_tests` 起真 Bash 会话时也用这个建管理器。
pub(super) fn manager(root: &Path) -> TerminalSessionManager {
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant".into(),
        user_id: "user-a".into(),
        user_hash: "hash-user-a".into(),
        user_root: root.to_path_buf(),
        ..Default::default()
    }));
    TerminalSessionManager::new(super::test_resource_dir(root), scope)
}

/// 等输出静默时的轮询间隔和最多轮数。
const SETTLE_POLL: Duration = Duration::from_millis(200);
const SETTLE_MAX_POLLS: usize = 50;

/// 等输出真正静默（连续两次读数不变）后的 cursor。shell 在命令输出之后还会接着写（ConPTY / PowerShell
/// 重绘提示符，Bash 的换行和下一个提示符），看到标记就取 cursor 或者固定 sleep 都有竞态。
pub(super) async fn settled_cursor(mgr: &TerminalSessionManager, shell_id: &str) -> u64 {
    let mut cursor = mgr.read(shell_id).await.expect("read cursor").cursor;
    for _ in 0..SETTLE_MAX_POLLS {
        tokio::time::sleep(SETTLE_POLL).await;
        let next = mgr.read(shell_id).await.expect("read cursor").cursor;
        if next == cursor {
            break;
        }
        cursor = next;
    }
    cursor
}

#[tokio::test]
async fn granted_thread_may_write_user_session_until_revoked() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = manager(dir.path());
    let info = mgr
        .create(CreateParams {
            owner: TerminalOwner::User,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::default_for_platform(),
            shell_command_line: None,
            command: String::new(),
            cwd: dir.path().to_path_buf(),
            remote: None,
        })
        .await
        .expect("create user session");
    let id = info.shell_id.as_str();

    mgr.grant_agent_write(id, "thread-a").await.expect("grant");
    mgr.write_for_agent(id, "echo granted", Some("thread-a"))
        .await
        .expect("granted thread writes");
    assert!(mgr
        .write_for_agent(id, "echo other", Some("thread-b"))
        .await
        .is_err());
    assert!(mgr.write_for_agent(id, "echo none", None).await.is_err());
    assert!(
        mgr.kill(id, TerminalOwner::Agent).await.is_err(),
        "a write grant never lets the agent close the terminal"
    );

    assert_eq!(mgr.revoke_agent_write_for_thread("thread-a"), vec![id]);
    assert!(mgr
        .write_for_agent(id, "echo revoked", Some("thread-a"))
        .await
        .is_err());
    mgr.kill(id, TerminalOwner::User).await.expect("kill");
}
