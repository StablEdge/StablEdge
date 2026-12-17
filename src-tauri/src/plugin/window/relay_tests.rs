//! 窗口中继运行时状态：就绪代数、挂起表、迟到应答与调用方核验。
//! 状态是进程级单例，本文件的用例经 `SERIAL` 串行。

use std::sync::{Mutex, MutexGuard};

use tokio::sync::oneshot::error::TryRecvError;

use super::*;

static SERIAL: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    let guard = SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    mark_offline(None);
    guard
}

fn success() -> PluginWindowRelayOutcome {
    PluginWindowRelayOutcome {
        ok: true,
        result: Some(serde_json::json!({ "queued": false })),
        error: None,
    }
}

#[test]
fn requests_are_refused_until_main_is_ready() {
    let _guard = serial();
    assert!(register("r-offline").is_none());
    mark_ready();
    assert!(register("r-online").is_some());
}

#[test]
fn respond_delivers_once_and_late_answers_are_dropped() {
    let _guard = serial();
    mark_ready();
    let mut receiver = register("r-1").expect("ready");
    assert!(answer("r-1", success()));
    assert_eq!(receiver.try_recv().expect("delivered"), success());
    assert!(!answer("r-1", success()), "second answer is dropped");
    assert!(!answer("r-unknown", success()));
}

#[test]
fn main_reload_ends_pending_requests_as_unavailable() {
    let _guard = serial();
    let first = mark_ready();
    let mut receiver = register("r-reload").expect("ready");
    let second = mark_ready();
    assert!(second > first);
    assert!(matches!(receiver.try_recv(), Err(TryRecvError::Closed)));
    assert!(
        !answer("r-reload", success()),
        "answer from the old page is dropped"
    );
}

#[test]
fn stale_offline_does_not_take_down_a_newer_ready() {
    let _guard = serial();
    let old = mark_ready();
    let current = mark_ready();
    assert_eq!(mark_offline(Some(old)), current);
    assert!(register("r-still-ready").is_some());
    mark_offline(Some(current));
    assert!(register("r-after-offline").is_none());
}

#[test]
fn main_destroyed_clears_everything() {
    let _guard = serial();
    mark_ready();
    let mut receiver = register("r-destroyed").expect("ready");
    on_main_destroyed();
    assert!(matches!(receiver.try_recv(), Err(TryRecvError::Closed)));
    assert!(register("r-after-destroy").is_none());
}

#[test]
fn only_registered_plugin_windows_may_relay() {
    let _guard = serial();
    for label in [MAIN, "workspace-2", "plugin-window-unknown"] {
        let error = caller_of(label, "instance").err().expect(label);
        assert_eq!(
            error.code,
            crate::plugin::generated_workspace_protocol::errors::PLUGIN_WORKSPACE_PERMISSION_DENIED
        );
    }
}
