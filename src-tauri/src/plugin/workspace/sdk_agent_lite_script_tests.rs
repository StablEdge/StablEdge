use super::*;

fn sdk_source() -> String {
    super::super::sdk_script::render(&serde_json::json!({
        "protocolVersion": "1.0",
        "instanceId": "test",
        "nonce": "test"
    }))
}

#[test]
fn agent_lite_and_account_use_registry_method_names() {
    let source = render();
    for method in [
        methods::AGENT_LITE_SEND,
        methods::AGENT_LITE_STOP,
        methods::AGENT_LITE_THREADS_LIST,
        methods::AGENT_LITE_THREADS_GET,
        methods::AGENT_LITE_MODELS_LIST,
        methods::AGENT_LITE_PROJECTS_LIST,
        methods::AGENT_LITE_REVEAL,
        methods::ACCOUNT_BALANCE_GET,
        methods::ACCOUNT_USAGE_BY_MODEL,
        methods::ACCOUNT_USAGE_GET,
    ] {
        assert!(
            source.contains(&format!(r#"request("{method}""#)),
            "{method}"
        );
    }
}

#[test]
fn agent_lite_members_match_sdk_type() {
    let source = render();
    for member in [
        "send: async (options)",
        "stop: (threadId)",
        "threads: Object.freeze",
        "get: (threadId, options = {})",
        "models: Object.freeze({ list: ()",
        "projects: Object.freeze({ list: ()",
        "reveal: (threadId)",
        "balance: Object.freeze({ get: ()",
        "byModel: ()",
    ] {
        assert!(source.contains(member), "{member}");
    }
}

#[test]
fn send_shapes_params_like_agent_trigger() {
    let source = render();
    let body = source
        .split(&format!(r#"request("{}", {{"#, methods::AGENT_LITE_SEND))
        .nth(1)
        .and_then(|rest| rest.split("});").next())
        .expect("send body");
    for field in [
        "message: fields.message",
        "thread: fields.thread",
        "model_key: fields.model_key",
        "summon: fields.summon",
        "capture_provider_id: providerId",
        "capture_blob_id: captured && captured.ref.blob_id",
    ] {
        assert!(body.contains(field), "{field}");
    }
    assert!(source.contains(r#"typeof options === "string" ? { message: options }"#));
    assert!(source.contains("providerId ? await captureProvider(providerId) : null"));
}

#[test]
fn thread_scoped_methods_send_snake_case_thread_id() {
    let source = render();
    assert!(source.contains(&format!(
        r#"request("{}", {{ thread_id: threadId }})"#,
        methods::AGENT_LITE_STOP
    )));
    for field in ["limit: options.limit", "before: options.before"] {
        assert!(source.contains(field), "{field}");
    }
}

#[test]
fn reveal_carries_the_same_user_gesture_flag_as_window_open() {
    let source = render();
    let body = source
        .split(&format!(r#"request("{}", {{"#, methods::AGENT_LITE_REVEAL))
        .nth(1)
        .and_then(|rest| rest.split("})").next())
        .expect("reveal body");
    assert!(body.contains("thread_id: threadId"));
    assert!(body.contains("user_activated: userActivated()"));
    assert!(super::super::sdk_window_script::render().contains("user_activated: userActivated()"));
}

#[test]
fn prepend_to_keeps_this_fragment_first() {
    let source = prepend_to("const agentApi = 1;".to_string());
    assert!(source.starts_with(&render()));
    assert!(source.ends_with("\nconst agentApi = 1;"));
}

#[test]
fn sdk_mounts_agent_lite_under_agent_and_account_at_top_level() {
    let source = sdk_source();
    assert!(source.contains("lite: agentLiteApi"));
    assert!(source.contains("account: accountApi"));
    assert!(source.contains("agent: agentApi"));
    // agentApi 定义时就引用 agentLiteApi，片段必须先于截图片段。
    assert!(source.find("const agentLiteApi").unwrap() < source.find("const agentApi").unwrap());
    assert!(
        source.find("const accountApi").unwrap()
            < source.find("Object.defineProperty(window").unwrap()
    );
    // 旧的本地合成事件不动。
    assert!(source.contains(r#"listeners.get("agent.completed")"#));
}

fn rule_for<'a>(envelope: &'a serde_json::Value, method: &str) -> &'a serde_json::Value {
    let rules = envelope["allOf"].as_array().expect("allOf");
    let found = rules
        .iter()
        .find(|rule| rule["if"]["properties"]["method"]["const"] == method);
    found.expect(method)
}

#[test]
fn bridge_schema_conditions_every_new_method_and_drops_trigger_cap() {
    let source = include_str!("../../../../plugin/protocol/v2/workspace-bridge.schema.json");
    let schema: serde_json::Value = serde_json::from_str(source).expect("schema json");
    let envelope = &schema["$defs"]["envelope"];
    let methods_enum = envelope["properties"]["method"]["enum"].to_string();
    let conditioned = envelope["allOf"].to_string();
    for method in [
        methods::AGENT_LITE_SEND,
        methods::AGENT_LITE_STOP,
        methods::AGENT_LITE_THREADS_LIST,
        methods::AGENT_LITE_THREADS_GET,
        methods::AGENT_LITE_MODELS_LIST,
        methods::AGENT_LITE_PROJECTS_LIST,
        methods::AGENT_LITE_REVEAL,
        methods::ACCOUNT_BALANCE_GET,
        methods::ACCOUNT_USAGE_BY_MODEL,
        methods::ACCOUNT_USAGE_GET,
    ] {
        assert!(methods_enum.contains(&format!("\"{method}\"")), "{method}");
        assert!(conditioned.contains(&format!("\"{method}\"")), "{method}");
    }
    let trigger = rule_for(envelope, methods::AGENT_TRIGGER);
    let message = &trigger["then"]["properties"]["params"]["properties"]["message"];
    assert_eq!(message["minLength"], 1);
    assert!(message.get("maxLength").is_none());
    let reveal = rule_for(envelope, methods::AGENT_LITE_REVEAL);
    let params = &reveal["then"]["properties"]["params"];
    assert_eq!(params["properties"]["user_activated"]["const"], true);
}

#[test]
fn registry_lists_new_events_and_documented_error_codes() {
    use crate::plugin::generated_workspace_protocol::{errors, events};
    assert_eq!(events::AGENT_LITE_RUN, "agent.lite.run");
    assert_eq!(events::ACCOUNT_CHANGED, "account.changed");
    let doc = include_str!("../../../../docs/error-codes.md");
    for code in [
        errors::PLUGIN_AGENT_LITE_THREAD_NOT_FOUND,
        errors::PLUGIN_AGENT_LITE_PROJECT_NOT_FOUND,
        errors::PLUGIN_AGENT_LITE_MODEL_NOT_ALLOWED,
        errors::PLUGIN_AGENT_LITE_REJECTED,
        errors::PLUGIN_AGENT_LITE_UNAVAILABLE,
    ] {
        assert!(doc.contains(&format!("`{code}`")), "{code}");
    }
}

#[test]
fn open_external_reuses_the_identical_user_activation_check() {
    let source = sdk_source();
    let check = "Boolean(navigator.userActivation && navigator.userActivation.isActive)";
    assert!(source.contains(&format!(
        "function userActivated() {{\n  return {check};\n}}"
    )));
    assert!(source.contains("{ url, user_activated: userActivated() }"));
    assert!(!source.contains(&format!("user_activated: {check}")));
}
