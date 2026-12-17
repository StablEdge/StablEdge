//! `scroll`：参数校验、脚本拼装、结果文案，以及 agent 浏览器上的成功 / 元素没找到 / 执行失败。

use super::*;
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::AgentBrowserState;
use serde_json::json;
use std::sync::Arc;
use tokio::sync::RwLock;

const THREAD: &str = "t1";

#[test]
fn spec_requires_direction_or_selector() {
    assert!(ScrollSpec::new(None, None, None).is_err());
    assert!(ScrollSpec::new(Some(" "), None, Some("  ")).is_err());
    let into_view = ScrollSpec::new(None, None, Some(" #a ")).unwrap();
    assert_eq!(into_view.selector, Some("#a"));
    assert_eq!(into_view.direction, None);
    let down = ScrollSpec::new(Some("down"), Some(300), None).unwrap();
    assert_eq!(down.direction, Some(ScrollDirection::Down));
    assert_eq!(down.amount, Some(300));
}

#[test]
fn spec_rejects_bad_direction_and_amount() {
    assert!(ScrollSpec::new(Some("sideways"), None, None).is_err());
    assert!(
        ScrollSpec::new(None, Some(100), Some("#a")).is_err(),
        "amount 要配 direction"
    );
    assert!(ScrollSpec::new(Some("down"), Some(0), None).is_err());
    assert!(ScrollSpec::new(Some("down"), Some(SCROLL_AMOUNT_MAX + 1), None).is_err());
    for d in ["up", "down", "left", "right", "top", "bottom"] {
        assert_eq!(ScrollDirection::parse(d).unwrap().wire(), d);
    }
}

#[test]
fn script_embeds_escaped_args_and_never_throws_on_missing() {
    let spec = ScrollSpec::new(Some("down"), Some(250), Some("a[href=\"/x\"]")).unwrap();
    let s = scroll_script(&spec);
    assert!(
        s.contains(r#"const sel = "a[href=\"/x\"]", dir = "down", amount = 250;"#),
        "{s}"
    );
    assert!(s.contains("return { found: false }"));
    assert!(!s.contains("throw"));
    let page = scroll_script(&ScrollSpec::new(Some("bottom"), None, None).unwrap());
    assert!(page.contains(r#"const sel = null, dir = "bottom", amount = null;"#));
    let wrapped = envelope_script(&spec);
    assert!(wrapped.contains("ok: true, value: JSON.stringify((() =>"));
}

#[test]
fn summary_reports_position_and_explains_no_movement() {
    let moved = ScrollOutcome {
        found: true,
        moved: true,
        container: "page".into(),
        y: 720,
        max_y: 3400,
        ..Default::default()
    };
    assert_eq!(moved.summary(), "页面已滚到 x=0, y=720（最大 x=0, y=3400）");
    let stuck = ScrollOutcome {
        found: true,
        container: "page".into(),
        ..Default::default()
    };
    assert!(stuck.summary().contains("位置没有变化"));
    assert!(stuck.summary().contains("可用 selector 指定容器"));
    let into_view = ScrollOutcome {
        found: true,
        moved: true,
        container: "into_view".into(),
        ..Default::default()
    };
    assert!(into_view.summary().starts_with("已把元素滚到视口中央"));
}

#[test]
fn missing_element_maps_through_backend_specific_error() {
    let spec = ScrollSpec::new(None, None, Some("#nope")).unwrap();
    let outcome = ScrollOutcome::from_value(&json!({ "found": false }));
    let err = outcome
        .into_result(&spec, |s| {
            AgentBrowserError::Validation(format!("missing {s}"))
        })
        .unwrap_err();
    assert!(matches!(err, AgentBrowserError::Validation(m) if m == "missing #nope"));
    // 结果不是对象（脚本被页面改写等）按没找到处理，不当成功。
    assert!(!ScrollOutcome::from_value(&json!("x")).found);
}

async fn agent_with_tab(eval_result: &str) -> (SharedState, Arc<MockBackend>) {
    let mock = Arc::new(MockBackend::default());
    *mock.eval_result.lock().unwrap() = Some(eval_result.to_string());
    let state: SharedState = Arc::new(RwLock::new(AgentBrowserState::with_backend(mock.clone())));
    service::open(&state, THREAD, "https://a.example", false, false)
        .await
        .unwrap();
    (state, mock)
}

fn envelope(value: serde_json::Value) -> String {
    json!({ "ok": true, "value": value.to_string() }).to_string()
}

#[tokio::test]
async fn agent_scroll_success_returns_position() {
    let result = envelope(json!({
        "found": true, "moved": true, "container": "page", "x": 0, "y": 600, "max_x": 0, "max_y": 2000
    }));
    let (state, mock) = agent_with_tab(&result).await;
    let spec = ScrollSpec::new(Some("down"), None, None).unwrap();
    let text = scroll_agent_tab(&state, THREAD, None, spec).await.unwrap();
    assert!(text.contains("y=600"), "{text}");
    assert!(mock.calls().iter().any(|c| c.starts_with("evaluate:t1:")));
}

#[tokio::test]
async fn agent_scroll_missing_element_is_validation_error() {
    let (state, _mock) = agent_with_tab(&envelope(json!({ "found": false }))).await;
    let spec = ScrollSpec::new(None, None, Some("#nope")).unwrap();
    let err = scroll_agent_tab(&state, THREAD, None, spec)
        .await
        .unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Validation(m) if m.contains("#nope")),
        "{err:?}"
    );
}

#[tokio::test]
async fn agent_scroll_script_failure_is_reported() {
    let failed = json!({ "ok": false, "error": "boom" }).to_string();
    let (state, _mock) = agent_with_tab(&failed).await;
    let spec = ScrollSpec::new(Some("up"), Some(100), None).unwrap();
    let err = scroll_agent_tab(&state, THREAD, None, spec)
        .await
        .unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Internal(m) if m == "boom"),
        "{err:?}"
    );
}

#[tokio::test]
async fn agent_scroll_without_session_does_not_evaluate() {
    let mock = Arc::new(MockBackend::default());
    let state: SharedState = Arc::new(RwLock::new(AgentBrowserState::with_backend(mock.clone())));
    let spec = ScrollSpec::new(Some("down"), None, None).unwrap();
    assert!(scroll_agent_tab(&state, THREAD, None, spec).await.is_err());
    assert!(mock.calls().iter().all(|c| !c.starts_with("evaluate:")));
}
