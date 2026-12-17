//! 宿主侧改名的图形版侧栏刷新：每个对象只通知一次，纯终端宿主里不报错。
use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::host::context::{install_for_test, HostContext};
use crate::host::events::EmitTarget;
use crate::host::headless::events::HeadlessEvents;
use crate::host::test_support::{install_loopback, LoopbackEvents, NoPaths, NotReady};

#[test]
fn rename_announces_the_sidebar_once_and_marks_it_for_the_bridge() {
    let events = Arc::new(LoopbackEvents::default());
    let _host = install_loopback(events.clone());
    let mut subscription = crate::host::subscribe(CHANNEL_THREAD_CHANGED);

    announce_renamed("thread-a", true);

    let expected = json!({ "thread_id": "thread-a", "busy": true, "retitled": true });
    // 宿主事件只有这一条：图形版侧栏一次；终端那一次是写库主体的 `title`，这条带标记，
    // 桥转发时不再给类别（`tui_bridge::thread_sync` 的单测钉住）。
    assert_eq!(
        events.sent(),
        vec![(
            EmitTarget::All,
            CHANNEL_THREAD_CHANGED.to_owned(),
            expected.clone()
        )]
    );
    assert_eq!(subscription.try_recv().unwrap(), Some(expected));
    assert_eq!(subscription.try_recv().unwrap(), None);
}

#[test]
fn headless_host_takes_the_sidebar_refresh_without_error() {
    let headless = HostContext::new(
        Arc::new(HeadlessEvents::default()),
        Arc::new(NoPaths),
        Arc::new(NotReady),
    );
    let host = install_for_test(headless);
    // 没有窗口也没有订阅方：只进总线，什么都不发生。
    announce_renamed("thread-a", false);
    drop(host);
    // 宿主上下文没注册时也只记 debug，不 panic。
    announce_renamed("thread-a", false);
}
