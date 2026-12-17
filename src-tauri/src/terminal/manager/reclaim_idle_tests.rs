//! 空闲回收单测：用注入的 `now` 代替真实等待，阈值取正式常量。

use super::*;
use crate::terminal::constants::AGENT_IDLE_TIMEOUT_SECS;

fn idle_after() -> Duration {
    Duration::from_secs(AGENT_IDLE_TIMEOUT_SECS)
}

/// 刚好越过空闲阈值的时刻。
fn past_timeout() -> Instant {
    Instant::now() + idle_after() + Duration::from_secs(1)
}

/// 最近一条命令已跑完、回到提示符。
async fn mark_idle(fixture: &Fixture) {
    let mut state = fixture.shared.state.lock().await;
    state.input_cursor = 5;
    state.command_done_cursor = 10;
}

/// agent 发了新命令、还没出现"命令结束"标记（如 dev server）。
async fn mark_running(fixture: &Fixture) {
    let mut state = fixture.shared.state.lock().await;
    state.command_done_cursor = 5;
    state.input_cursor = 10;
}

async fn last_activity(fixture: &Fixture) -> Instant {
    fixture.shared.state.lock().await.last_activity
}

#[tokio::test]
async fn idle_agent_terminal_past_timeout_is_reclaimed() {
    let manager = manager();
    let idle = insert(&manager, "idle", TerminalOwner::Agent, Some("thread-a")).await;
    mark_idle(&idle).await;

    let reclaimed = manager
        .reclaim_idle_agent_sessions(past_timeout(), idle_after())
        .await;

    assert_eq!(reclaimed, 1);
    assert!(idle.killed());
    assert_eq!(idle.status().await, TerminalStatus::Killed);
    assert!(!registered(&manager, "idle").await);
}

#[tokio::test]
async fn idle_agent_terminal_within_timeout_is_kept() {
    let manager = manager();
    let idle = insert(&manager, "idle", TerminalOwner::Agent, Some("thread-a")).await;
    mark_idle(&idle).await;
    let almost = Instant::now() + idle_after() - Duration::from_secs(60);

    assert_eq!(
        manager
            .reclaim_idle_agent_sessions(almost, idle_after())
            .await,
        0
    );
    assert!(!idle.killed());
    assert!(registered(&manager, "idle").await);
}

#[tokio::test]
async fn running_command_is_never_reclaimed() {
    let manager = manager();
    let busy = insert(&manager, "busy", TerminalOwner::Agent, Some("thread-a")).await;
    mark_running(&busy).await;

    let reclaimed = manager
        .reclaim_idle_agent_sessions(past_timeout(), idle_after())
        .await;

    assert_eq!(reclaimed, 0);
    assert!(!busy.killed());
    assert_eq!(busy.status().await, TerminalStatus::Running);
    assert!(registered(&manager, "busy").await);
}

#[tokio::test]
async fn user_and_unclassifiable_terminals_are_never_reclaimed() {
    let manager = manager();
    let user = insert(&manager, "user", TerminalOwner::User, None).await;
    let unbound = insert(&manager, "unbound", TerminalOwner::Agent, None).await;
    let cmd = insert_with_markers(
        &manager,
        "cmd",
        TerminalOwner::Agent,
        Some("thread-a"),
        false,
    )
    .await;
    for fixture in [&user, &unbound, &cmd] {
        mark_idle(fixture).await;
    }

    let reclaimed = manager
        .reclaim_idle_agent_sessions(past_timeout(), idle_after())
        .await;

    assert_eq!(reclaimed, 0);
    for (id, fixture) in [("user", &user), ("unbound", &unbound), ("cmd", &cmd)] {
        assert!(!fixture.killed(), "{id} must stay alive");
        assert!(registered(&manager, id).await);
    }
}

#[tokio::test]
async fn sessions_in_use_are_skipped_without_blocking() {
    let manager = manager();
    let idle = insert(&manager, "idle", TerminalOwner::Agent, Some("thread-a")).await;
    mark_idle(&idle).await;
    let held = idle.shared.state.lock().await;

    // 状态锁被别人拿着：清扫跳过它并立即返回，不在注册表锁里等。
    let sweep = manager.reclaim_idle_agent_sessions(past_timeout(), idle_after());
    let reclaimed = tokio::time::timeout(Duration::from_secs(5), sweep)
        .await
        .expect("sweep must not wait on a busy session");

    assert_eq!(reclaimed, 0);
    drop(held);
    assert!(registered(&manager, "idle").await);
}

#[tokio::test]
async fn read_write_and_wait_refresh_last_activity() {
    let manager = manager();
    let fixture = insert(&manager, "s", TerminalOwner::Agent, Some("thread-a")).await;

    let before = last_activity(&fixture).await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    manager.read("s").await.expect("read");
    let after_read = last_activity(&fixture).await;
    assert!(after_read > before, "read refreshes activity");

    tokio::time::sleep(Duration::from_millis(5)).await;
    manager
        .write("s", "echo hi", TerminalOwner::Agent)
        .await
        .expect("write");
    let after_write = last_activity(&fixture).await;
    assert!(after_write > after_read, "write refreshes activity");

    tokio::time::sleep(Duration::from_millis(5)).await;
    manager
        .write_for_agent("s", "echo again", Some("thread-a"))
        .await
        .expect("agent write");
    let after_agent_write = last_activity(&fixture).await;
    assert!(
        after_agent_write > after_write,
        "agent write refreshes activity"
    );

    tokio::time::sleep(Duration::from_millis(5)).await;
    manager
        .wait_until("s", 1, Some("never-matches"), 0, TerminalWaitUntil::Output)
        .await
        .expect("wait");
    assert!(
        last_activity(&fixture).await > after_agent_write,
        "wait refreshes activity"
    );
}

#[tokio::test]
async fn refreshed_activity_postpones_reclaim() {
    let manager = manager();
    let fixture = insert(&manager, "s", TerminalOwner::Agent, Some("thread-a")).await;
    mark_idle(&fixture).await;
    let deadline = Instant::now() + idle_after() + Duration::from_millis(50);

    tokio::time::sleep(Duration::from_millis(100)).await;
    manager.read("s").await.expect("read");

    // 按旧活动时刻已过阈值，但刚读过，回收要往后推。
    assert_eq!(
        manager
            .reclaim_idle_agent_sessions(deadline, idle_after())
            .await,
        0
    );
    assert!(registered(&manager, "s").await);
}

#[tokio::test]
async fn idle_sweeper_starts_only_once() {
    let manager = Arc::new(manager());
    assert!(manager.start_idle_sweeper());
    assert!(!manager.start_idle_sweeper());
}
