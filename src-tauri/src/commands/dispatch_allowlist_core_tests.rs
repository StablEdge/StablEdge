//! 三个入口都要连 UB、收整份 `AppState`，单测构造不出来；这里只钉写守卫的形状：
//! 当前令牌放行、旧令牌按 `SCOPE_STALE` 拒绝且不发请求（用假宿主代替 `AppState`）。

use super::*;
use crate::commands::core_host::fake::FakeHost;
use crate::commands::scope_guard::SCOPE_STALE;
use std::sync::atomic::{AtomicBool, Ordering};

#[test]
fn op_names_follow_gui_commands() {
    assert_eq!(ops::SET, "dispatch_allowlist_set");
    assert_eq!(ops::REMOVE, "dispatch_allowlist_remove");
}

#[tokio::test]
async fn set_guard_passes_current_token() {
    let host = FakeHost::new();
    let view = guarded(&host, &host.token(), ops::SET, async {
        Ok(DispatchAllowlistView::default())
    })
    .await
    .expect("guarded");
    assert!(view.entries.is_empty());
}

#[tokio::test]
async fn remove_guard_rejects_stale_token_before_request() {
    let host = FakeHost::new();
    let sent = AtomicBool::new(false);
    let result = guarded(&host, &host.stale_token(), ops::REMOVE, async {
        sent.store(true, Ordering::SeqCst);
        Ok(DispatchAllowlistView::default())
    })
    .await;
    assert_eq!(
        result.map(|_| ()).map_err(|e| e.code),
        Err(SCOPE_STALE.to_string())
    );
    assert!(!sent.load(Ordering::SeqCst));
}
