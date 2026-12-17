use super::*;
use crate::task_engine::active::CancelToken;
use serde_json::json;
use std::sync::{Arc, Mutex};

/// `code → end`：code 的代码为空，宿主 `code_run` 在启动进程前就拒绝（`CODE_RUN_INVALID`），稳定失败。
fn code_then_end() -> TaskGraph {
    serde_json::from_value(json!({
        "nodes": [
            {"type": "code", "id": "c", "config": {"language": "javascript", "code": ""}},
            {"type": "end", "id": "e"},
        ],
        "edges": [{"from": "c", "fromPort": "result", "to": "e", "toPort": "result"}],
    }))
    .expect("graph parses")
}

fn statuses(env: RunEnv) -> Vec<(String, TaskRunStatus, String)> {
    env.into_trace()
        .steps()
        .iter()
        .map(|s| (s.node_id.clone(), s.status, s.summary.clone()))
        .collect()
}

#[tokio::test]
async fn failed_node_stops_the_flow_and_the_rest_is_skipped() {
    let env = RunEnv::new(Arc::new(CancelToken::default()), None);
    let graph = code_then_end();
    let result = run_flow(&env, &graph, String::new(), Outputs::new()).await;
    assert_eq!(result.failed_node_id.as_deref(), Some("c"));
    assert!(!result.cancelled);
    let steps = statuses(env);
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0].0, "c");
    assert!(steps[0].1 == TaskRunStatus::Failed);
    assert!(steps[0]
        .2
        .contains(crate::security::code_run::CODE_RUN_INVALID));
    assert_eq!(steps[1].0, "e");
    assert!(steps[1].1 == TaskRunStatus::Skipped);
}

#[tokio::test]
async fn cancelled_before_start_marks_every_node_cancelled() {
    let cancel = Arc::new(CancelToken::default());
    cancel.cancel();
    let env = RunEnv::new(cancel, None);
    let graph = code_then_end();
    let result = run_flow(&env, &graph, String::new(), Outputs::new()).await;
    assert!(result.cancelled);
    assert!(result.failed_node_id.is_none());
    let steps = statuses(env);
    assert_eq!(steps.len(), 2);
    assert!(steps.iter().all(|s| s.1 == TaskRunStatus::Cancelled));
}

#[tokio::test]
async fn node_hook_sees_every_state_change() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let hook: NodeHook = Box::new(move |step| {
        sink.lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((step.node_id.clone(), step.status));
    });
    let env = RunEnv::new(Arc::new(CancelToken::default()), Some(hook));
    let graph = code_then_end();
    run_flow(&env, &graph, String::new(), Outputs::new()).await;
    let seen = seen.lock().unwrap_or_else(|e| e.into_inner());
    let ids: Vec<&str> = seen.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, vec!["c", "c", "e"]);
    assert!(seen[0].1 == TaskRunStatus::Running);
}
