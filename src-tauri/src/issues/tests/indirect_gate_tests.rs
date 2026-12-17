//! 间接执行守门：受任务约束的会话不能用任务图这类间接执行工具；
//! 不受约束的会话不受影响；查不清时 fail-closed，码与越档重校一致。另测 `/secure/issue/exec-gate`
//! 的判定分支（路由的可测部分 `decide`）。

use super::fixtures::*;
use crate::issues::binding::constraint;
use crate::issues::codes::{
    ISSUE_GATE_LOOKUP_FAILED, ISSUE_GATE_PARENT_MISSING, ISSUE_GATE_THREAD_UNKNOWN,
    ISSUE_INDIRECT_EXEC_DENIED,
};
use crate::issues::indirect_gate::{
    self, IndirectAction, ACTION_PLUGIN_WORKER, ACTION_SCRIPT_PATH, ACTION_TASK_GRAPH,
};
use crate::security::error::SecurityError;
use crate::security::server::routes::issue_exec_gate::{decide, request};
use crate::security::server::routes::plugin_worker::issue_gate as worker_gate;
use axum::http::StatusCode;
use std::path::Path;

const PLAIN: &str = "thread-plain";
const GHOST: &str = "thread-ghost";
const CHILD: &str = "subagent-child";

/// 任务库里有一条派给 [`AGENT`] 的 open 任务，`user.db` 里登记 AGENT 与 PLAIN。
fn constrained_root() -> tempfile::TempDir {
    let (dir, mut conn) = db();
    create(&mut conn);
    let users = crate::storage::db::open_user_db(dir.path()).unwrap();
    for thread in [AGENT, PLAIN] {
        users
            .execute(
                "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
                [thread],
            )
            .unwrap();
    }
    dir
}

fn denied_code(result: Result<(), indirect_gate::IndirectDenied>) -> &'static str {
    let denied = result.expect_err("应被拒");
    assert!(
        denied.message.starts_with(denied.code),
        "消息应以错误码开头：{}",
        denied.message
    );
    denied.code
}

#[test]
fn action_wire_values_round_trip() {
    let wire = [ACTION_TASK_GRAPH, ACTION_PLUGIN_WORKER, ACTION_SCRIPT_PATH];
    assert_eq!(IndirectAction::ALL.len(), wire.len());
    for (action, value) in IndirectAction::ALL.into_iter().zip(wire) {
        assert_eq!(action.as_str(), value);
        assert_eq!(IndirectAction::parse(value), Some(action));
    }
    for retired in ["shell", "skill_script"] {
        assert_eq!(IndirectAction::parse(retired), None);
    }
}

#[tokio::test]
async fn constrained_session_is_denied_every_indirect_action() {
    let dir = constrained_root();
    let root = dir.path().to_path_buf();
    for action in IndirectAction::ALL {
        let result = indirect_gate::guard(root.clone(), Some(AGENT.to_owned()), action).await;
        let denied = result.clone().unwrap_err();
        assert_eq!(denied_code(result), ISSUE_INDIRECT_EXEC_DENIED);
        assert!(
            denied.message.contains(action.as_str()),
            "{}",
            denied.message
        );
    }
}

#[tokio::test]
async fn unconstrained_session_and_missing_thread_are_allowed() {
    let dir = constrained_root();
    let root = dir.path().to_path_buf();
    for action in IndirectAction::ALL {
        let plain = Some(PLAIN.to_owned());
        assert!(indirect_gate::guard(root.clone(), plain, action)
            .await
            .is_ok());
        // thread_id 为 None / 空白：与终端守门一致，视为不受约束。
        assert!(indirect_gate::guard(root.clone(), None, action)
            .await
            .is_ok());
        let blank = Some("  ".to_owned());
        assert!(indirect_gate::guard(root.clone(), blank, action)
            .await
            .is_ok());
    }
    // 本机从没建过任务：谁都不受约束，连未知会话也放行。
    let empty = tempfile::tempdir().unwrap();
    let ghost = Some(GHOST.to_owned());
    let action = IndirectAction::TaskGraph;
    let result = indirect_gate::guard(empty.path().to_path_buf(), ghost, action).await;
    assert!(result.is_ok());
}

#[test]
fn unclear_chain_fails_closed_with_gate_codes() {
    let dir = constrained_root();
    let root: &Path = dir.path();
    let mut lookup = parents(&[(CHILD, GHOST)]);
    lookup.1 = vec![GHOST.to_owned()];
    for action in IndirectAction::ALL {
        let ghost = indirect_gate::verdict(constraint(root, GHOST, &lookup), action);
        assert_eq!(denied_code(ghost), ISSUE_GATE_THREAD_UNKNOWN);
        let child = indirect_gate::verdict(constraint(root, CHILD, &lookup), action);
        assert_eq!(denied_code(child), ISSUE_GATE_PARENT_MISSING);
    }
    let mut broken = parents(&[]);
    broken.2 = true;
    let failed =
        indirect_gate::verdict(constraint(root, PLAIN, &broken), IndirectAction::TaskGraph);
    assert_eq!(denied_code(failed), ISSUE_GATE_LOOKUP_FAILED);
    // 子代理沿归属链继承父对话的任务约束。
    let inherited = parents(&[(CHILD, AGENT)]);
    let child = indirect_gate::verdict(
        constraint(root, CHILD, &inherited),
        IndirectAction::TaskGraph,
    );
    assert_eq!(denied_code(child), ISSUE_INDIRECT_EXEC_DENIED);
}

#[tokio::test]
async fn exec_gate_route_reports_verdicts() {
    let dir = constrained_root();
    let root = dir.path().to_path_buf();

    let bound = decide(root.clone(), request(Some(AGENT), ACTION_TASK_GRAPH))
        .await
        .expect("判定");
    assert!(!bound.allowed());
    assert_eq!(bound.code(), Some(ISSUE_INDIRECT_EXEC_DENIED));
    assert!(bound
        .message()
        .is_some_and(|m| m.starts_with(ISSUE_INDIRECT_EXEC_DENIED)));

    let plain = decide(root.clone(), request(Some(PLAIN), ACTION_TASK_GRAPH))
        .await
        .expect("判定");
    assert!(plain.allowed());
    assert_eq!(plain.code(), None);

    let none = decide(root.clone(), request(None, ACTION_TASK_GRAPH))
        .await
        .expect("判定");
    assert!(none.allowed());

    let ghost = decide(root.clone(), request(Some(GHOST), ACTION_TASK_GRAPH))
        .await
        .expect("判定");
    assert!(!ghost.allowed());
    assert_eq!(ghost.code(), Some(ISSUE_GATE_THREAD_UNKNOWN));

    let unknown = decide(root.clone(), request(Some(AGENT), "shell")).await;
    assert!(matches!(unknown, Err(SecurityError::Validation(_))));

    let worker = decide(root.clone(), request(Some(AGENT), ACTION_PLUGIN_WORKER))
        .await
        .expect("判定");
    assert!(!worker.allowed());
    assert_eq!(worker.code(), Some(ISSUE_INDIRECT_EXEC_DENIED));
    let worker_plain = decide(root.clone(), request(Some(PLAIN), ACTION_PLUGIN_WORKER))
        .await
        .expect("判定");
    assert!(worker_plain.allowed());

    // script_path：受约束会话拒、普通会话放行。
    let script = decide(root.clone(), request(Some(AGENT), ACTION_SCRIPT_PATH))
        .await
        .expect("判定");
    assert!(!script.allowed());
    assert_eq!(script.code(), Some(ISSUE_INDIRECT_EXEC_DENIED));
    assert!(script
        .message()
        .is_some_and(|m| m.contains(ACTION_SCRIPT_PATH)));
    let script_plain = decide(root, request(Some(PLAIN), ACTION_SCRIPT_PATH))
        .await
        .expect("判定");
    assert!(script_plain.allowed());
}

async fn body_json(response: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

/// 宿主 `/secure/plugin/worker/invoke` 自己再判一次：sidecar 漏判时受约束会话仍被 403 拒绝。
#[tokio::test]
async fn plugin_worker_route_denies_constrained_session() {
    let dir = constrained_root();
    let root = dir.path().to_path_buf();
    let denied = worker_gate(root.clone(), Some(AGENT.to_owned()))
        .await
        .expect_err("受约束会话应被拒");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let body = body_json(denied).await;
    assert_eq!(body["code"], ISSUE_INDIRECT_EXEC_DENIED);
    let error = body["error"].as_str().unwrap_or_default();
    assert!(error.starts_with(ISSUE_INDIRECT_EXEC_DENIED), "{error}");
    assert!(error.contains(ACTION_PLUGIN_WORKER), "{error}");

    // 归属链查不清同样拒绝，码与越档重校一致。
    let ghost = worker_gate(root, Some(GHOST.to_owned()))
        .await
        .expect_err("查不清应被拒");
    assert_eq!(body_json(ghost).await["code"], ISSUE_GATE_THREAD_UNKNOWN);
}

/// `plugin_workspace(action=invoke_action)` 走同一判定，拒绝体保持 workspace 错误信封（code/message/retryable）。
#[tokio::test]
async fn invoke_action_denial_uses_workspace_envelope() {
    use crate::security::server::routes::plugin_workspace::WorkspaceActionError;
    use axum::response::IntoResponse;
    let dir = constrained_root();
    let root = dir.path().to_path_buf();
    let action = IndirectAction::PluginWorker;
    let denied = indirect_gate::guard(root.clone(), Some(AGENT.to_owned()), action)
        .await
        .expect_err("受约束会话应被拒");
    let response = WorkspaceActionError::from(denied).into_response();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let body = body_json(response).await;
    assert_eq!(body["code"], ISSUE_INDIRECT_EXEC_DENIED);
    assert_eq!(body["retryable"], false);
    assert!(body["message"]
        .as_str()
        .is_some_and(|m| m.starts_with(ISSUE_INDIRECT_EXEC_DENIED)));
    let plain = Some(PLAIN.to_owned());
    assert!(indirect_gate::guard(root, plain, action).await.is_ok());
}

#[tokio::test]
async fn plugin_worker_route_keeps_plain_session_and_threadless_calls() {
    let dir = constrained_root();
    let root = dir.path().to_path_buf();
    assert!(worker_gate(root.clone(), Some(PLAIN.to_owned()))
        .await
        .is_ok());
    assert!(worker_gate(root.clone(), None).await.is_ok());
    assert!(worker_gate(root, Some(" ".to_owned())).await.is_ok());
    let empty = tempfile::tempdir().unwrap();
    assert!(
        worker_gate(empty.path().to_path_buf(), Some(GHOST.to_owned()))
            .await
            .is_ok()
    );
}
