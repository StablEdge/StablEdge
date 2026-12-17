//! 满额腾位单测：先用假会话把注册表填满，再走真实 `create`。

use super::*;
use crate::terminal::manager::reclaim::finish_reclaimed;

/// 停在提示符、最近活动在 `age` 之前的 Agent 会话。
async fn insert_idle(manager: &TerminalSessionManager, shell_id: &str, age: Duration) -> Fixture {
    let fixture = insert(manager, shell_id, TerminalOwner::Agent, Some("thread-a")).await;
    {
        let mut state = fixture.shared.state.lock().await;
        state.input_cursor = 5;
        state.command_done_cursor = 10;
        state.last_activity = Instant::now()
            .checked_sub(age)
            .unwrap_or(state.last_activity);
    }
    fixture
}

/// 插入 `count` 个仍在跑命令的 Agent 会话。
async fn fill_running(manager: &TerminalSessionManager, count: usize) {
    for index in 0..count {
        let fixture = insert(
            manager,
            &format!("busy{index}"),
            TerminalOwner::Agent,
            Some("thread-a"),
        )
        .await;
        let mut state = fixture.shared.state.lock().await;
        state.command_done_cursor = 5;
        state.input_cursor = 10;
    }
}

async fn session_count(manager: &TerminalSessionManager) -> usize {
    manager.sessions.lock().await.len()
}

fn params(owner: TerminalOwner, cwd: &std::path::Path) -> CreateParams {
    CreateParams {
        owner,
        kind: TerminalKind::Local,
        shell: TerminalShellKind::PowerShell,
        shell_command_line: None,
        command: String::new(),
        cwd: cwd.to_path_buf(),
        remote: None,
    }
}

#[tokio::test]
async fn evicts_the_least_recently_used_idle_agent_terminal() {
    let manager = manager();
    fill_running(&manager, MAX_LIVE_SESSIONS - 3).await;
    let newer = insert_idle(&manager, "newer", Duration::from_secs(10)).await;
    let oldest = insert_idle(&manager, "oldest", Duration::from_secs(30)).await;
    let user = insert(&manager, "user", TerminalOwner::User, None).await;
    assert_eq!(session_count(&manager).await, MAX_LIVE_SESSIONS);

    let evicted = {
        let mut sessions = manager.sessions.lock().await;
        manager.evict_idle_for_slot(&mut sessions)
    };
    assert_eq!(evicted.len(), 1);
    finish_reclaimed(evicted).await;

    assert!(oldest.killed());
    assert_eq!(oldest.status().await, TerminalStatus::Killed);
    assert!(!registered(&manager, "oldest").await);
    assert!(!newer.killed() && registered(&manager, "newer").await);
    assert!(!user.killed() && registered(&manager, "user").await);
    assert_eq!(session_count(&manager).await, MAX_LIVE_SESSIONS - 1);
}

#[tokio::test]
async fn no_eviction_below_the_limit() {
    let manager = manager();
    let idle = insert_idle(&manager, "idle", Duration::from_secs(30)).await;
    let evicted = {
        let mut sessions = manager.sessions.lock().await;
        manager.evict_idle_for_slot(&mut sessions)
    };
    assert!(evicted.is_empty());
    assert!(!idle.killed() && registered(&manager, "idle").await);
}

#[tokio::test]
async fn full_of_running_and_user_terminals_still_reports_the_limit() {
    let dir = tempfile::tempdir().unwrap();
    let manager = manager_at(dir.path());
    fill_running(&manager, MAX_LIVE_SESSIONS - 1).await;
    let user = insert(&manager, "user", TerminalOwner::User, None).await;
    {
        let mut state = user.shared.state.lock().await;
        state.input_cursor = 5;
        state.command_done_cursor = 10;
    }

    for owner in [TerminalOwner::Agent, TerminalOwner::User] {
        let error = manager
            .create(params(owner, dir.path()))
            .await
            .expect_err("no idle agent terminal to evict");
        assert!(
            error.to_string().contains("session limit reached"),
            "unexpected error: {error}"
        );
    }
    assert!(!user.killed());
    assert_eq!(session_count(&manager).await, MAX_LIVE_SESSIONS);
}

#[cfg(target_os = "windows")]
#[tokio::test]
async fn full_registry_makes_room_for_new_agent_and_user_terminals() {
    let dir = tempfile::tempdir().unwrap();
    let manager = manager_at(dir.path());
    fill_running(&manager, MAX_LIVE_SESSIONS - 2).await;
    let newer = insert_idle(&manager, "newer", Duration::from_secs(10)).await;
    let oldest = insert_idle(&manager, "oldest", Duration::from_secs(30)).await;

    let agent = manager
        .create(params(TerminalOwner::Agent, dir.path()))
        .await
        .expect("agent terminal gets the oldest idle slot");
    assert!(oldest.killed() && !registered(&manager, "oldest").await);
    assert!(!newer.killed(), "only one slot was needed");
    assert_eq!(session_count(&manager).await, MAX_LIVE_SESSIONS);

    let user = manager
        .create(params(TerminalOwner::User, dir.path()))
        .await
        .expect("user terminal gets the next idle slot");
    assert!(newer.killed() && !registered(&manager, "newer").await);
    assert_eq!(session_count(&manager).await, MAX_LIVE_SESSIONS);

    for (id, owner) in [
        (agent.shell_id, TerminalOwner::Agent),
        (user.shell_id, TerminalOwner::User),
    ] {
        let _ = manager.kill(&id, owner).await;
    }
}
