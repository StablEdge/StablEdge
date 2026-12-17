use serde_json::{json, Map, Value};

use super::*;

fn to_json(value: impl Serialize) -> Value {
    serde_json::to_value(value).unwrap()
}

#[test]
fn initialize_reads_only_the_capabilities_we_use() {
    // 规范示例：fs / terminal 能力我方不解析。
    let request: InitializeRequest = serde_json::from_value(json!({
        "protocolVersion": 1,
        "clientCapabilities": {
            "fs": {"readTextFile": true, "writeTextFile": true},
            "terminal": true
        },
        "clientInfo": {"name": "zed", "version": "1.0.0"}
    }))
    .unwrap();
    let caps = request.client_capabilities;
    assert!(!caps.auth.terminal);
    assert!(!caps.elicitation_form());
    assert!(!caps.notices());
}

#[test]
fn elicitation_and_notices_need_a_non_null_object() {
    let caps = |value: Value| -> ClientCapabilities { serde_json::from_value(value).unwrap() };
    assert!(caps(json!({"elicitation": {"form": {}}})).elicitation_form());
    assert!(!caps(json!({"elicitation": {}})).elicitation_form());
    assert!(!caps(json!({"elicitation": {"form": null}})).elicitation_form());
    assert!(!caps(json!({"elicitation": {"url": {}}})).elicitation_form());
    assert!(caps(json!({"session": {"notices": {}}})).notices());
    assert!(!caps(json!({"session": {"notices": null}})).notices());
    assert!(caps(json!({"auth": {"terminal": true}})).auth.terminal);
}

#[test]
fn initialize_without_capabilities_defaults() {
    let request: InitializeRequest = serde_json::from_value(json!({"protocolVersion": 1})).unwrap();
    assert_eq!(request.client_capabilities, ClientCapabilities::default());
}

#[test]
fn content_blocks_parse_by_type() {
    let blocks: Vec<ContentBlock> = serde_json::from_value(json!([
        {"type": "text", "text": "hi"},
        {"type": "image", "data": "AAAA", "mimeType": "image/png"},
        {"type": "resource_link", "uri": "file:///a.rs", "name": "a.rs", "title": "A"},
        {"type": "resource", "resource": {"uri": "file:///b.rs", "text": "fn b() {}", "mimeType": "text/x-rust"}},
        {"type": "resource", "resource": {"uri": "file:///c.bin", "blob": "AAAA"}},
        {"type": "audio", "data": "AAAA", "mimeType": "audio/wav"}
    ]))
    .unwrap();
    assert_eq!(
        blocks,
        vec![
            ContentBlock::Text { text: "hi".into() },
            ContentBlock::Image {
                data: "AAAA".into(),
                mime_type: "image/png".into()
            },
            ContentBlock::ResourceLink {
                uri: "file:///a.rs".into()
            },
            ContentBlock::Resource {
                resource: EmbeddedResource::Text {
                    uri: "file:///b.rs".into(),
                    text: "fn b() {}".into()
                }
            },
            ContentBlock::Resource {
                resource: EmbeddedResource::Blob {
                    uri: "file:///c.bin".into()
                }
            },
            ContentBlock::Unsupported,
        ]
    );
}

#[test]
fn prompt_request_example_parses() {
    let request: PromptRequest = serde_json::from_value(json!({
        "sessionId": "sess_abc123def456",
        "prompt": [{"type": "text", "text": "Can you analyze this code for potential issues?"}]
    }))
    .unwrap();
    assert_eq!(request.session_id, "sess_abc123def456");
    assert_eq!(request.prompt.len(), 1);
}

#[test]
fn permission_outcomes_parse() {
    let selected: PermissionResponse =
        serde_json::from_value(json!({"outcome": {"outcome": "selected", "optionId": "once"}}))
            .unwrap();
    assert_eq!(
        selected.outcome,
        PermissionOutcome::Selected {
            option_id: "once".into()
        }
    );
    let cancelled: PermissionResponse =
        serde_json::from_value(json!({"outcome": {"outcome": "cancelled"}})).unwrap();
    assert_eq!(cancelled.outcome, PermissionOutcome::Cancelled);
}

#[test]
fn elicitation_response_content_is_optional() {
    let declined: ElicitationResponse =
        serde_json::from_value(json!({"action": "decline"})).unwrap();
    assert_eq!(declined.content, None);
    let accepted: ElicitationResponse =
        serde_json::from_value(json!({"action": "accept", "content": {"q1": "A"}})).unwrap();
    assert_eq!(accepted.action, ELICITATION_ACCEPT);
    assert_eq!(accepted.content.unwrap()["q1"], json!("A"));
}

#[test]
fn session_updates_use_the_spec_shape() {
    let chunk = SessionNotification {
        session_id: "s".into(),
        update: SessionUpdate::AgentMessageChunk {
            content: TextContent::of("hi"),
        },
    };
    assert_eq!(
        to_json(chunk),
        json!({"sessionId": "s", "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": "hi"}
        }})
    );
    let tool = SessionUpdate::ToolCall(ToolCallUpdate {
        tool_call_id: "c1".into(),
        title: Some("Read a.rs".into()),
        kind: Some(ToolKind::Read),
        status: Some(ToolStatus::InProgress),
        raw_input: Some(json!({"path": "a.rs"})),
        ..ToolCallUpdate::default()
    });
    assert_eq!(
        to_json(tool),
        json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "c1",
            "title": "Read a.rs",
            "kind": "read",
            "status": "in_progress",
            "rawInput": {"path": "a.rs"}
        })
    );
    let done = SessionUpdate::ToolCallUpdate(ToolCallUpdate {
        tool_call_id: "c1".into(),
        status: Some(ToolStatus::Completed),
        content: Some(vec![ToolCallContent::Content {
            content: TextContent::of("ok"),
        }]),
        ..ToolCallUpdate::default()
    });
    assert_eq!(
        to_json(done),
        json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "c1",
            "status": "completed",
            "content": [{"type": "content", "content": {"type": "text", "text": "ok"}}]
        })
    );
    assert_eq!(
        to_json(SessionUpdate::CurrentModeUpdate {
            current_mode_id: "plan".into()
        }),
        json!({"sessionUpdate": "current_mode_update", "currentModeId": "plan"})
    );
    assert_eq!(
        to_json(SessionUpdate::ConfigOptionUpdate {
            config_options: Vec::new()
        }),
        json!({"sessionUpdate": "config_option_update", "configOptions": []})
    );
    assert_eq!(
        to_json(SessionUpdate::Plan {
            entries: vec![PlanEntry {
                content: "a".into(),
                priority: "medium".into(),
                status: "pending".into()
            }]
        }),
        json!({"sessionUpdate": "plan", "entries": [{"content": "a", "priority": "medium", "status": "pending"}]})
    );
}

#[test]
fn initialize_response_shape() {
    let mut meta = Map::new();
    meta.insert("com.stabledge/principal_kind".into(), json!("personal"));
    let response = InitializeResponse {
        protocol_version: PROTOCOL_VERSION,
        agent_capabilities: AgentCapabilities {
            load_session: true,
            prompt_capabilities: PromptCapabilities {
                image: true,
                audio: false,
                embedded_context: true,
            },
            session_capabilities: SessionCapabilities::default(),
        },
        auth_methods: vec![
            AuthMethod {
                id: "stabledge-login".into(),
                name: "Log in".into(),
                description: Some("hint".into()),
                kind: None,
                args: None,
            },
            AuthMethod {
                id: "stabledge-login".into(),
                name: "Log in".into(),
                description: None,
                kind: Some("terminal".into()),
                args: Some(vec!["login".into()]),
            },
        ],
        agent_info: Implementation {
            name: "stabledge".into(),
            title: "StablEdge".into(),
            version: "0.4.6".into(),
            meta: Some(meta),
        },
    };
    assert_eq!(
        to_json(response),
        json!({
            "protocolVersion": 1,
            "agentCapabilities": {
                "loadSession": true,
                "promptCapabilities": {"image": true, "audio": false, "embeddedContext": true},
                "sessionCapabilities": {"list": {}, "resume": {}, "close": {}}
            },
            "authMethods": [
                {"id": "stabledge-login", "name": "Log in", "description": "hint"},
                {"id": "stabledge-login", "name": "Log in", "type": "terminal", "args": ["login"]}
            ],
            "agentInfo": {
                "name": "stabledge",
                "title": "StablEdge",
                "version": "0.4.6",
                "_meta": {"com.stabledge/principal_kind": "personal"}
            }
        })
    );
}

#[test]
fn setup_and_list_skip_absent_fields() {
    let setup = SessionSetup {
        session_id: None,
        modes: SessionModeState {
            current_mode_id: "chat".into(),
            available_modes: vec![SessionMode {
                id: "chat".into(),
                name: "Chat".into(),
                description: None,
            }],
        },
        config_options: vec![ConfigOption {
            id: "mode".into(),
            name: "Mode".into(),
            category: "mode".into(),
            kind: "select".into(),
            current_value: "chat".into(),
            options: vec![SelectOption {
                value: "chat".into(),
                name: "Chat".into(),
                description: None,
            }],
        }],
    };
    assert_eq!(
        to_json(setup),
        json!({
            "modes": {"currentModeId": "chat", "availableModes": [{"id": "chat", "name": "Chat"}]},
            "configOptions": [{
                "id": "mode", "name": "Mode", "category": "mode", "type": "select",
                "currentValue": "chat", "options": [{"value": "chat", "name": "Chat"}]
            }]
        })
    );
    let list = ListSessionsResponse {
        sessions: vec![SessionInfo {
            session_id: "t1".into(),
            cwd: "/w".into(),
            title: None,
            updated_at: Some("1970-01-01T00:00:00.000Z".into()),
        }],
        next_cursor: None,
    };
    assert_eq!(
        to_json(list),
        json!({"sessions": [{"sessionId": "t1", "cwd": "/w", "updatedAt": "1970-01-01T00:00:00.000Z"}]})
    );
}

#[test]
fn stop_reasons_and_permission_kinds_are_snake_case() {
    assert_eq!(
        to_json(PromptResponse {
            stop_reason: StopReason::EndTurn
        }),
        json!({"stopReason": "end_turn"})
    );
    assert_eq!(to_json(StopReason::MaxTokens), json!("max_tokens"));
    assert_eq!(to_json(PermissionKind::AllowAlways), json!("allow_always"));
    assert_eq!(to_json(PermissionKind::RejectOnce), json!("reject_once"));
}

#[test]
fn cancel_request_round_trips() {
    let request = CancelRequest {
        request_id: json!(3),
    };
    assert_eq!(to_json(&request), json!({"requestId": 3}));
    let parsed: CancelRequest = serde_json::from_value(json!({"requestId": "a"})).unwrap();
    assert_eq!(parsed.request_id, json!("a"));
}
