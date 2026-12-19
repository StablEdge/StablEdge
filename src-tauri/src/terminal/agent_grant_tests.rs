use super::constants::BASH_INTEGRATION_RELATIVE_PATH;
use super::*;
use crate::state::{AccountScope, AccountScopeSnapshot};
use futures_util::FutureExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const BASH_INTEGRATION: &str = include_str!("../../resources/terminal/bash-integration.sh");

/// 用例拿自己的临时目录当资源目录。PowerShell 的集成脚本编在程序里，用不着它；Bash 的是随包文件，
/// 不摆进去会话建不起来（`shell_integration::build`），默认 shell 是 Bash 的系统上这些用例就全红。
fn resource_dir(root: &Path) -> PathBuf {
    if TerminalShellKind::default_for_platform() == TerminalShellKind::Bash {
        let script = root.join(BASH_INTEGRATION_RELATIVE_PATH);
        let script_dir = script.parent().expect("script dir");
        std::fs::create_dir_all(script_dir).expect("create script dir");
        std::fs::write(&script, BASH_INTEGRATION).expect("write bash integration");
    }
    root.to_path_buf()
}

/// 用例用的管理器：丢弃时把还开着的会话结束掉，用例正常跑完和断言失败都走这里。
///
/// Windows 上丢掉会话就关了 ConPTY，shell 跟着退。Unix 上读输出的任务还握着 PTY 的一头，shell 不退，
/// 这个阻塞任务也就不退，`#[tokio::test]` 的运行时收尾时要等它，用例永远不结束。
/// 产品代码摘掉活会话前都先结束它（`kill`、`kill_all`、回收），只有用例会把活会话直接丢掉。
pub(crate) struct TestManager(TerminalSessionManager);

impl std::ops::Deref for TestManager {
    type Target = TerminalSessionManager;

    fn deref(&self) -> &TerminalSessionManager {
        &self.0
    }
}

impl Drop for TestManager {
    fn drop(&mut self) {
        // 丢弃时不能等。会话表的锁此刻没人占，`kill_all` 轮询一次就做完。
        let _ = self.0.kill_all().now_or_never();
    }
}

/// `mod.rs` 里的会话用例也用这两个建管理器；别的模块要起真终端的用例（任务守门）用前一个。
pub(crate) fn manager(root: &Path) -> TestManager {
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant".into(),
        user_id: "user-a".into(),
        user_hash: "hash-user-a".into(),
        user_root: root.to_path_buf(),
        ..Default::default()
    }));
    manager_in(root, scope)
}

pub(super) fn manager_in(root: &Path, scope: Arc<AccountScope>) -> TestManager {
    TestManager(TerminalSessionManager::new(resource_dir(root), scope))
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
