use super::*;
use crate::plugin::generated_workspace_protocol::{events, methods};

#[test]
fn bridge_keeps_v2_agent_api_as_local_migration_shim() {
    let source = include_str!("sdk_script.rs");
    let capture_source = include_str!("sdk_capture_script.rs");
    assert!(source.contains("agent: agentApi"));
    assert!(capture_source.contains("request: legacyAgent.request"));
    assert!(source.contains("migrated_to_chat: true"));
}

#[test]
fn bridge_exposes_plugin_private_i18n_only() {
    let source = include_str!("sdk_script.rs");
    // 词条只来自 host_locale_changed / bridge_ready 下发的包内词表。
    assert!(source.contains("const i18nState"));
    assert!(source.contains("i18nState.messages[key]"));
}

#[test]
fn bridge_exposes_generic_host_services_without_topbar_business_logic() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("services: Object.freeze"));
    assert!(source.contains("serviceId, method, params"));
    assert!(!source.contains("cpu_percent"));
}

#[test]
fn bridge_forwards_explicit_network_response_options() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("response_type: options.response_type"));
    assert!(source.contains("body_encoding: options.body_encoding"));
    assert!(source.contains("max_bytes: options.max_bytes"));
    assert!(source.contains(crate::plugin::host_net::SERVICE_ID));
}

#[test]
fn bridge_applies_host_theme_on_ready_and_theme_changed() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("function applyHostTheme(payload)"));
    assert!(source.contains("applyHostThemeVars(payload.vars)"));
    assert!(source.contains(&format!(
        r#"events.on("{}", applyHostTheme)"#,
        events::HOST_THEME_CHANGED
    )));
    let ready = source
        .split(&format!(r#"request("{}")"#, methods::BRIDGE_READY))
        .nth(1)
        .and_then(|rest| rest.split("return host;").next())
        .expect("ready body");
    assert!(ready.contains("applyHostTheme(host)"));
    // 主题函数必须先于 ready() 定义，否则 ready 回包时引用未初始化。
    assert!(
        source.find("function applyHostTheme").unwrap()
            < source.find("Object.defineProperty(window").unwrap()
    );
}

#[test]
fn bridge_requests_always_settle_with_platform_error_codes() {
    use crate::plugin::generated_workspace_protocol::errors;
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains(&super::super::sdk_request_script::render()));
    // request 片段必须先于第一个调用方定义；回包统一经 settleBridgeReply 结算（清兜底定时器）。
    assert!(
        source.find("function request(").unwrap() < source.find("function reportCrash").unwrap()
    );
    assert!(source.contains("if (message.request_id && settleBridgeReply(message)) return;"));
    assert!(!source.contains("pending.has("));
    assert!(source.contains("hostBridgeDeadlineMs(method, params) + SDK_TIMEOUT_SLACK_MS"));
    assert!(source.contains("} catch (error) {"));
    assert!(source.contains(errors::PLUGIN_WORKSPACE_BRIDGE_TIMEOUT));
    assert!(source.contains(errors::PLUGIN_WORKSPACE_INVALID_REQUEST));
    assert!(source.contains(&format!(
        r#"const WORKER_INVOKE_METHOD = "{}";"#,
        methods::WORKER_INVOKE
    )));
    for value in ["30000", "100", "120000", "900000", "5000"] {
        assert!(
            source.contains(&format!("_MS = {value};")),
            "missing deadline {value}"
        );
    }
}

#[test]
fn bridge_defers_ready_event_until_dom_is_parsed() {
    let source = include_str!("sdk_script.rs");
    assert!(source.contains("DOMContentLoaded"));
    assert!(source.contains("announceReady"));
}

#[test]
fn bridge_exposes_storage_usage_for_quota_aware_plugins() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("getUsage:"));
    assert!(source.contains(methods::STORAGE_USAGE));
}

#[test]
fn bridge_exposes_blob_resolve_for_reopening_persistent_blobs() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("resolve: (blobId)"));
    assert!(source.contains(methods::STORAGE_BLOB_RESOLVE));
}

#[test]
fn bridge_blob_chunks_fit_the_protocol_frame_budget() {
    let source = include_str!("sdk_script.rs");
    let schema = include_str!("../../../../plugin/protocol/v2/workspace-bridge.schema.json");
    assert!(source.contains("const BLOB_CHUNK_BYTES = 131072;"));
    assert!(schema
        .contains(r#""data_base64": { "type": "string", "minLength": 1, "maxLength": 196608 }"#));
}

#[test]
fn bridge_exposes_files_dialog_without_unpublished_directory_apis() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("files: filesApi"));
    assert!(source.contains("exportBlob"));
    assert!(source.contains("openFile"));
    assert!(source.contains("/^[0-9a-f]{32}$/"));
    assert!(source.contains(methods::FILES_EXPORT_BLOB));
    assert!(source.contains(methods::FILES_OPEN_FILE));
    assert!(!source.contains("selectDirectory:"));
    assert!(!source.contains("requestProjectDirectory:"));
    assert!(!source.contains("files.write"));
}

#[test]
fn bridge_exposes_editor_read_document_without_path_arguments() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("editor: Object.freeze"));
    assert!(source.contains(&format!(
        r#"readDocument: () => request("{}")"#,
        methods::EDITOR_READ_DOCUMENT
    )));
}

#[test]
fn bridge_save_document_sends_chunks_without_path() {
    let source = render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }));
    assert!(source.contains("async saveDocument(content)"));
    assert!(source.contains(&format!(
        r#"request("{}", {{"#,
        methods::EDITOR_SAVE_DOCUMENT
    )));
    assert!(source.contains("chunk_base64: blobToBase64"));
    assert!(source.contains(&format!(
        r#"events.on("{}", listener)"#,
        events::EDITOR_SAVE_REQUESTED
    )));
    let save = source
        .split("async saveDocument(content)")
        .nth(1)
        .and_then(|rest| rest.split("onSaveRequested").next())
        .expect("saveDocument body");
    assert!(!save.contains("path"));
}
