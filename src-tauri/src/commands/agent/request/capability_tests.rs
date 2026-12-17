//! `explicit_capabilities` 的反序列化与透传：宿主不做业务判断，原样交给 sidecar。

use super::capability_ref::CapabilityRefKind;
use super::*;
use serde_json::{json, Value};

fn parse(capabilities: Option<Value>) -> SendMessageRequest {
    let mut body = json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
    });
    if let Some(capabilities) = capabilities {
        body["explicit_capabilities"] = capabilities;
    }
    serde_json::from_value(body).unwrap()
}

fn payload(request: &SendMessageRequest) -> Value {
    serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap()
}

#[test]
fn explicit_capabilities_deserialize_all_kinds() {
    let request = parse(Some(json!([
        { "kind": "plugin", "target": "example.background" },
        { "kind": "mcp_server", "target": "github" },
        { "kind": "mcp_tool", "target": "mcp__github__list_issues" },
        { "kind": "cli", "target": "gh" },
    ])));
    let kinds: Vec<CapabilityRefKind> = request
        .explicit_capabilities
        .unwrap()
        .into_iter()
        .map(|item| item.kind)
        .collect();
    assert_eq!(
        kinds,
        [
            CapabilityRefKind::Plugin,
            CapabilityRefKind::McpServer,
            CapabilityRefKind::McpTool,
            CapabilityRefKind::Cli,
        ]
    );
}

#[test]
fn explicit_capabilities_are_forwarded_verbatim() {
    let refs = json!([
        { "kind": "mcp_tool", "target": "mcp__github__list_issues" },
        { "kind": "cli", "target": "gh" },
    ]);
    let value = payload(&parse(Some(refs.clone())));
    assert_eq!(value["explicit_capabilities"], refs);
}

#[test]
fn explicit_capabilities_are_omitted_when_absent_or_empty() {
    assert!(parse(None).explicit_capabilities.is_none());
    assert!(payload(&parse(None)).get("explicit_capabilities").is_none());
    let empty = payload(&parse(Some(json!([]))));
    assert!(empty.get("explicit_capabilities").is_none());
}

#[test]
fn explicit_packs_are_forwarded_verbatim_and_omitted_when_empty() {
    let packs = json!([{
        "id": "p1",
        "name": "周报",
        "version": 3,
        "auto_approve": false,
        "skills": ["docx"],
        "kb_folders": [{ "id": "0b6f5a52-1c0f-4c55-9a43-2f1e7b0c9d11", "title": "模板" }],
    }]);
    let mut request = parse(None);
    assert!(payload(&request).get("explicit_packs").is_none());
    request.explicit_packs = serde_json::from_value(packs.clone()).unwrap();
    assert_eq!(payload(&request)["explicit_packs"], packs);
}

#[test]
fn unknown_capability_kinds_and_missing_targets_are_rejected() {
    let mut body = json!({ "message": "x", "thread_id": "t", "stream_id": "s" });
    body["explicit_capabilities"] = json!([{ "kind": "skill", "target": "pdf" }]);
    assert!(serde_json::from_value::<SendMessageRequest>(body.clone()).is_err());
    body["explicit_capabilities"] = json!([{ "kind": "cli" }]);
    assert!(serde_json::from_value::<SendMessageRequest>(body).is_err());
}
