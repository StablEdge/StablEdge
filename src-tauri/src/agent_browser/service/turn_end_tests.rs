//! 轮末 Cookie 回写（`external::sync_cookies_back_at_turn_end` / `spawn_turn_end_write_back`）：
//! 只在这一轮用过 agent 浏览器、会话仍在时导出；任何一次回写（close / close_tab / login）都清掉标记，
//! 轮末不重复写。

use super::external::sync_cookies_back_at_turn_end;
use super::*;
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::AgentBrowserState;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

const THREAD: &str = "t1";
const EXPORT: &str = "get_cookies:t1";

/// 有用户目录、后端支持 Cookie 同步（默认登录态共享开）的状态；临时目录随返回值存活。
fn sharing_state() -> (SharedState, Arc<MockBackend>, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let mock = Arc::new(MockBackend {
        cookie_sync: true,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(tmp.path().to_path_buf()),
    ));
    (state, mock, tmp)
}

fn exports(mock: &MockBackend) -> usize {
    mock.calls().iter().filter(|c| *c == EXPORT).count()
}

async fn open_example(state: &SharedState) {
    open(state, THREAD, "https://a.example", false, false)
        .await
        .unwrap();
}

#[tokio::test]
async fn turn_end_exports_when_browser_was_used_this_turn() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 1, "{:?}", mock.calls());
    assert!(
        state.read().await.session_for_thread(THREAD).is_some(),
        "轮末回写不关闭会话"
    );
}

#[tokio::test]
async fn turn_end_skips_when_browser_unused_since_last_write_back() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    // 下一轮没碰 agent 浏览器：不再导出。
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 1, "{:?}", mock.calls());
}

#[tokio::test]
async fn any_resolved_action_marks_session_for_next_turn_end() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    // 下一轮做了一个按标签解析的动作（click / type / text 等都先经 resolve_target）。
    resolve_target(&state, THREAD, None).await.unwrap();
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 2, "{:?}", mock.calls());
}

#[tokio::test]
async fn explicit_write_back_clears_mark_so_turn_end_does_not_repeat() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    // close_tab（关最后一个标签）/ login / 切换登录方式都走 sync_cookies_back。
    sync_cookies_back(&state, THREAD).await;
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 1, "{:?}", mock.calls());
}

#[tokio::test]
async fn turn_end_after_close_does_not_export_or_reopen() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    close(&state, THREAD, false).await.unwrap();
    let before = mock.calls().len();
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 1, "只有 close 那一次：{:?}", mock.calls());
    assert_eq!(mock.calls().len(), before, "轮末不调后端、不拉起浏览器");
}

#[tokio::test]
async fn turn_end_without_session_or_sharing_never_exports() {
    // 没开过 agent 浏览器。
    let (state, mock, _tmp) = sharing_state();
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 0);

    // 后端不支持 Cookie 同步 / 没有用户目录：用过也不导出。
    let mock = Arc::new(MockBackend::default());
    let state: SharedState = Arc::new(RwLock::new(AgentBrowserState::with_backend(mock.clone())));
    open_example(&state).await;
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), 0, "{:?}", mock.calls());
}

#[tokio::test]
async fn spawned_turn_end_write_back_runs_in_background() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    spawn_turn_end_write_back(state.clone(), THREAD.to_string());
    for _ in 0..100 {
        if exports(&mock) == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(exports(&mock), 1, "{:?}", mock.calls());
    assert!(
        !state.write().await.take_cookies_dirty(THREAD),
        "回写后标记已清"
    );
}

#[tokio::test]
async fn concurrent_write_backs_never_overlap_and_turn_end_does_not_repeat() {
    let (state, mock, _tmp) = sharing_state();
    open_example(&state).await;
    // 显式回写一次后再用一次，然后显式回写与轮末并发：两条经同一把锁串行。
    sync_cookies_back(&state, THREAD).await;
    resolve_target(&state, THREAD, None).await.unwrap();
    let (a, b) = tokio::join!(
        sync_cookies_back(&state, THREAD),
        sync_cookies_back_at_turn_end(&state, THREAD)
    );
    let _ = (a, b);
    // 第一次显式回写 1 次；并发的两条里显式那条必写，轮末那条只在先拿到锁时写。
    let n = exports(&mock);
    assert!((2..=3).contains(&n), "{:?}", mock.calls());
    sync_cookies_back_at_turn_end(&state, THREAD).await;
    assert_eq!(exports(&mock), n, "之后没再用过，轮末不再导出");
}
