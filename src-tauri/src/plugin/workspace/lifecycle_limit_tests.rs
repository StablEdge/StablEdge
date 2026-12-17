//! 插件平台 #11：`request_emit`（emit 与 invoke_action 共用）的事件名与 payload 上限
//! 报专用变体，并带上实际大小与上限；上限判断先于注册表查询，所以不需要真实插件。

use super::{PluginWorkspaceError, PluginWorkspaceService, MAX_ACTION_EVENT_BYTES};
use crate::plugin::workspace::MAX_BRIDGE_MESSAGE_BYTES;

const PLUGIN_ID: &str = "example.plugin";
const WORKSPACE_ID: &str = "main";

fn service() -> (tempfile::TempDir, PluginWorkspaceService) {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("plugin"),
        root.path().join("plugindata"),
        root.path().to_path_buf(),
    );
    (root, service)
}

fn emit(
    service: &PluginWorkspaceService,
    event: &str,
    payload: serde_json::Value,
) -> Result<(), PluginWorkspaceError> {
    service.request_emit(PLUGIN_ID, WORKSPACE_ID, event, payload, None)
}

#[test]
fn empty_or_overlong_event_names_report_action_event_invalid() {
    let (_root, service) = service();
    let overlong = "e".repeat(MAX_ACTION_EVENT_BYTES + 1);
    for event in ["", overlong.as_str()] {
        let result = emit(&service, event, serde_json::json!({}));
        match result {
            Err(PluginWorkspaceError::ActionEventInvalid {
                actual_bytes,
                limit_bytes,
            }) => {
                assert_eq!(actual_bytes, event.len() as u64);
                assert_eq!(limit_bytes, MAX_ACTION_EVENT_BYTES as u64);
            }
            other => panic!("event len {}: {other:?}", event.len()),
        }
    }
}

#[test]
fn event_name_at_the_limit_passes_the_length_check() {
    let (_root, service) = service();
    let at_limit = "e".repeat(MAX_ACTION_EVENT_BYTES);
    let result = emit(&service, &at_limit, serde_json::json!({}));
    assert!(
        !matches!(result, Err(PluginWorkspaceError::ActionEventInvalid { .. })),
        "{result:?}"
    );
}

#[test]
fn oversized_payload_reports_action_payload_too_large() {
    let (_root, service) = service();
    let payload = serde_json::json!({ "text": "x".repeat(MAX_BRIDGE_MESSAGE_BYTES) });
    match emit(&service, "doc.replace", payload) {
        Err(PluginWorkspaceError::ActionPayloadTooLarge {
            actual_bytes,
            limit_bytes,
        }) => {
            assert!(actual_bytes > limit_bytes);
            assert_eq!(limit_bytes, MAX_BRIDGE_MESSAGE_BYTES as u64);
        }
        other => panic!("{other:?}"),
    }
}
