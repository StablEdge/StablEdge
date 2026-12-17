//! 插件平台 #11：Agent 调插件动作时，事件名非法、payload 超限各有专用码并带大小，
//! 不再报「资源路径无效」「存储额度已用完」。

use axum::http::StatusCode;

use super::WorkspaceActionError;
use crate::plugin::workspace::PluginWorkspaceError::{ActionEventInvalid, ActionPayloadTooLarge};

#[test]
fn invalid_action_event_has_dedicated_code_with_sizes() {
    let event = WorkspaceActionError::from_workspace(ActionEventInvalid {
        actual_bytes: 81,
        limit_bytes: 80,
    });
    assert_eq!(event.status, StatusCode::BAD_REQUEST);
    assert_eq!(event.body["code"], "PLUGIN_WORKSPACE_ACTION_EVENT_INVALID");
    assert_eq!(event.body["retryable"], false);
    assert_eq!(event.body["details"]["actualBytes"], 81);
    assert_eq!(event.body["details"]["limitBytes"], 80);
    assert!(!event.body["message"].as_str().unwrap().contains("路径"));
}

#[test]
fn oversized_action_payload_has_dedicated_code_with_sizes() {
    let payload = WorkspaceActionError::from_workspace(ActionPayloadTooLarge {
        actual_bytes: 2_000_000,
        limit_bytes: 1_048_576,
    });
    assert_eq!(payload.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        payload.body["code"],
        "PLUGIN_WORKSPACE_ACTION_PAYLOAD_TOO_LARGE"
    );
    assert_eq!(payload.body["retryable"], false);
    assert_eq!(payload.body["details"]["actualBytes"], 2_000_000);
    assert_eq!(payload.body["details"]["limitBytes"], 1_048_576);
    assert!(!payload.body["message"].as_str().unwrap().contains("存储"));
}
