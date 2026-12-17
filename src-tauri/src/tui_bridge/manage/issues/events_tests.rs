//! 推送合并：同键去重、丢事件改推 `null`、白名单只留最新版本、按负载取键；宿主事件经订阅进合并器。
//!
//! 回环上下文只对当前线程生效，所以发、收都在测试线程上（`#[tokio::test]` 默认单线程）。

use super::*;
use crate::host::test_support::{install_loopback, LoopbackEvents};
use serde_json::json;

const ISSUE_A: &str = "issue-a";
const ISSUE_B: &str = "issue-b";
const MASTER: &str = "master-a";
const OTHER_DOMAIN: &str = "notifications";
const REVISION_OLD: i64 = 3;
const REVISION_NEW: i64 = 4;
/// 回环总线不会自己关闭：等 `pump` 处理完已到事件的时限。
const PUMP_WAIT: Duration = Duration::from_millis(50);

fn issues() -> Coalescer {
    Coalescer::new(events::ISSUES_CHANGED, fields::ISSUE_ID, Keep::Each)
}

#[test]
fn same_key_in_a_window_is_pushed_once() {
    let coalescer = issues();
    assert!(
        coalescer.note(json!(ISSUE_A)),
        "first event starts the window"
    );
    assert!(!coalescer.note(json!(ISSUE_A)));
    assert!(!coalescer.note(json!(ISSUE_B)));

    assert_eq!(
        coalescer.take(),
        vec![
            json!({ "issue_id": ISSUE_A }),
            json!({ "issue_id": ISSUE_B })
        ]
    );
    assert!(coalescer.note(json!(ISSUE_A)), "take starts a new window");
}

#[test]
fn lag_turns_the_window_into_one_resync() {
    let coalescer = issues();
    coalescer.note(json!(ISSUE_A));
    coalescer.note(Value::Null);
    coalescer.note(json!(ISSUE_B));

    assert_eq!(coalescer.take(), vec![json!({ "issue_id": null })]);
    assert!(coalescer.take().is_empty());
}

#[test]
fn latest_mode_keeps_only_the_last_key() {
    let coalescer = Coalescer::new(
        events::DISPATCH_ALLOWLIST_CHANGED,
        fields::REVISION,
        Keep::Latest,
    );
    coalescer.note(json!(REVISION_OLD));
    coalescer.note(json!(REVISION_NEW));

    assert_eq!(coalescer.take(), vec![json!({ "revision": REVISION_NEW })]);
}

#[test]
fn keys_come_from_host_payloads() {
    assert_eq!(
        issue_key(&json!({ "issue_id": ISSUE_A })),
        Some(json!(ISSUE_A))
    );
    assert_eq!(issue_key(&json!({})), Some(Value::Null));
    assert_eq!(
        question_key(&json!({ "master_thread_id": MASTER, "pending_count": 1 })),
        Some(json!(MASTER))
    );
    assert_eq!(
        allowlist_key(&json!({ "domain": DOMAIN_DISPATCH_PREFS, "revision": REVISION_NEW })),
        Some(json!(REVISION_NEW))
    );
    assert_eq!(
        allowlist_key(&json!({ "domain": OTHER_DOMAIN, "revision": REVISION_NEW })),
        None,
        "other sync domains are not forwarded"
    );
}

#[test]
fn every_route_targets_its_own_event() {
    let pushed: Vec<_> = ROUTES.iter().map(|route| route.event).collect();
    assert_eq!(
        pushed,
        vec![
            events::ISSUES_CHANGED,
            events::QUESTIONS_CHANGED,
            events::DISPATCH_ALLOWLIST_CHANGED
        ]
    );
}

#[tokio::test]
async fn host_issue_changed_reaches_the_coalescer_once() {
    let _guard = install_loopback(Arc::new(LoopbackEvents::default()));
    let subscription = crate::host::subscribe(ISSUE_CHANGED);
    crate::host::emit(ISSUE_CHANGED, json!({ "issue_id": ISSUE_A })).expect("emit");
    crate::host::emit(ISSUE_CHANGED, json!({ "issue_id": ISSUE_A })).expect("emit");
    let coalescer = Arc::new(issues());
    let (seen, lagged) = (Arc::clone(&coalescer), Arc::clone(&coalescer));

    let pumped = host_feed::pump(
        subscription,
        ISSUE_CHANGED,
        move |payload| {
            if let Some(key) = issue_key(&payload) {
                seen.note(key);
            }
        },
        move |_| {
            lagged.note(Value::Null);
        },
    );
    let _ = tokio::time::timeout(PUMP_WAIT, pumped).await;

    assert_eq!(coalescer.take(), vec![json!({ "issue_id": ISSUE_A })]);
}
