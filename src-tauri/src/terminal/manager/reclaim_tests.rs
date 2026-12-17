//! 兜底回收单测：用假后端直接登记会话，不起真实 shell。

use super::super::*;
use std::sync::atomic::AtomicBool;

#[path = "reclaim_idle_tests.rs"]
mod idle;
#[path = "reclaim_slot_tests.rs"]
mod slot;

struct FakeBackend {
    killed: Arc<AtomicBool>,
}

impl TerminalBackend for FakeBackend {
    fn write(&self, _bytes: &[u8]) -> Result<(), SecurityError> {
        Ok(())
    }

    fn resize(&self, _rows: u16, _cols: u16) {}

    fn kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
    }
}

/// 测试里登记的一个会话：留着 shared 与 kill 标记供断言。
struct Fixture {
    shared: Arc<SessionShared>,
    killed: Arc<AtomicBool>,
}

impl Fixture {
    fn killed(&self) -> bool {
        self.killed.load(Ordering::SeqCst)
    }

    async fn status(&self) -> TerminalStatus {
        self.shared.state.lock().await.status
    }
}

/// 只登记假会话、不起 shell 的用例：用户根不会被读写，给一个不存在的绝对路径，
/// 万一误触盘也不会落到 cwd 的 `user.db`。
fn manager() -> TerminalSessionManager {
    manager_at(&std::env::temp_dir().join("stabledge-reclaim-tests-no-disk"))
}

/// 会走真实 `create` 的用例：用户根用用例自己的临时目录（User 会话启动时会打开其中的 `user.db`）。
fn manager_at(root: &std::path::Path) -> TerminalSessionManager {
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        tenant_id: "tenant".into(),
        user_id: "user-a".into(),
        user_hash: "hash-user-a".into(),
        user_root: root.to_path_buf(),
        ..Default::default()
    }));
    TerminalSessionManager::new(root.to_path_buf(), scope)
}

/// 直接往注册表里放一个会输出"命令结束"标记的会话；`thread` 为 None 时表示未绑定 thread。
async fn insert(
    manager: &TerminalSessionManager,
    shell_id: &str,
    owner: TerminalOwner,
    thread: Option<&str>,
) -> Fixture {
    insert_with_markers(manager, shell_id, owner, thread, true).await
}

async fn insert_with_markers(
    manager: &TerminalSessionManager,
    shell_id: &str,
    owner: TerminalOwner,
    thread: Option<&str>,
    command_markers: bool,
) -> Fixture {
    let killed = Arc::new(AtomicBool::new(false));
    let shared = Arc::new(SessionShared {
        owner,
        kind: TerminalKind::Local,
        shell: TerminalShellKind::PowerShell,
        command: String::new(),
        cwd: ".".into(),
        created_at_ms: now_ms(),
        process_id: None,
        log_path: PathBuf::from(format!("{shell_id}.log")),
        state: Mutex::new(SessionState::new_running()),
        notify: Notify::new(),
        log_writer: None,
        command_markers,
    });
    let entry = SessionEntry {
        scope: manager.account_scope.snapshot(),
        agent_thread_id: thread.map(str::to_string),
        shared: shared.clone(),
        backend: Box::new(FakeBackend {
            killed: killed.clone(),
        }),
    };
    manager
        .sessions
        .lock()
        .await
        .insert(shell_id.to_string(), entry);
    Fixture { shared, killed }
}

async fn registered(manager: &TerminalSessionManager, shell_id: &str) -> bool {
    manager.sessions.lock().await.contains_key(shell_id)
}

#[tokio::test]
async fn kill_agent_thread_only_ends_and_removes_that_threads_sessions() {
    let manager = manager();
    let a1 = insert(&manager, "a1", TerminalOwner::Agent, Some("thread-a")).await;
    let a2 = insert(&manager, "a2", TerminalOwner::Agent, Some("thread-a")).await;
    let b = insert(&manager, "b", TerminalOwner::Agent, Some("thread-b")).await;
    let user = insert(&manager, "user", TerminalOwner::User, None).await;
    manager.agent_grants.grant("user", "thread-a");

    assert_eq!(manager.kill_agent_thread("thread-a").await, 2);

    for (id, fixture) in [("a1", &a1), ("a2", &a2)] {
        assert!(fixture.killed(), "{id} backend should be killed");
        assert_eq!(fixture.status().await, TerminalStatus::Killed);
        assert!(
            !registered(&manager, id).await,
            "{id} should leave the registry"
        );
    }
    for (id, fixture) in [("b", &b), ("user", &user)] {
        assert!(!fixture.killed(), "{id} must stay alive");
        assert_eq!(fixture.status().await, TerminalStatus::Running);
        assert!(registered(&manager, id).await);
    }
    // 专注模式交给 thread-a 的用户终端：不结束，授权也不受影响。
    assert!(manager.agent_grants.allows("user", Some("thread-a")));
}

#[tokio::test]
async fn kill_agent_thread_ignores_blank_or_unknown_threads() {
    let manager = manager();
    let a = insert(&manager, "a", TerminalOwner::Agent, Some("thread-a")).await;

    assert_eq!(manager.kill_agent_thread("  ").await, 0);
    assert_eq!(manager.kill_agent_thread("thread-x").await, 0);

    assert!(!a.killed());
    assert!(registered(&manager, "a").await);
}

#[tokio::test]
async fn reclaimed_sessions_free_their_slots() {
    let manager = manager();
    for index in 0..MAX_LIVE_SESSIONS {
        let id = format!("s{index}");
        insert(&manager, &id, TerminalOwner::Agent, Some("thread-a")).await;
    }
    assert_eq!(manager.sessions.lock().await.len(), MAX_LIVE_SESSIONS);

    manager.kill_agent_thread("thread-a").await;

    assert!(manager.sessions.lock().await.is_empty());
    assert!(manager.list().await.is_empty());
}
