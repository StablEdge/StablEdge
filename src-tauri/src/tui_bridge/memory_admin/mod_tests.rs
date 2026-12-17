use serde_json::json;

use super::*;
use crate::recall::generated_memory_contract::{MemoryKind, MemoryScope};
use crate::tui_bridge::protocol::manage::codes as manage_codes;
use crate::tui_bridge::protocol_settings_write as settings_write;

#[test]
fn own_methods_route_here_and_nothing_else() {
    for method in METHODS {
        assert!(handles(method), "{method}");
    }
    for other in [
        "memory",
        "memory.",
        "manage.list",
        "settings.get",
        "threads.delete",
    ] {
        assert!(!handles(other), "{other}");
    }
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄。
    assert_eq!(
        capabilities(),
        [
            "memory.manage",
            "project_rules.write",
            "sandbox_network.write"
        ]
    );
}

#[test]
fn list_filter_reads_snake_case_params() {
    let filter = memory::list_filter(&json!({
        "scope": "project",
        "workspace_uuid": " ws-1 ",
        "keyword": "stash",
        "offset": 20,
    }))
    .unwrap();
    assert_eq!(filter.scope, Some(MemoryScope::Project));
    assert_eq!(filter.workspace_uuid.as_deref(), Some("ws-1"));
    assert_eq!(filter.keyword.as_deref(), Some("stash"));
    assert_eq!(filter.tag, None);
    assert_eq!((filter.offset, filter.limit), (20, 0));
    let empty = memory::list_filter(&json!({})).unwrap();
    assert_eq!(empty.scope, None);
}

#[test]
fn bad_list_params_are_bad_requests() {
    for params in [
        json!({ "scope": "thread" }),
        json!({ "offset": -1 }),
        json!({ "limit": "10" }),
        json!({ "limit": u64::from(u32::MAX) + 1 }),
    ] {
        let error = memory::list_filter(&params).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST, "{params}");
    }
}

#[test]
fn enums_follow_the_service_wire_names() {
    let kind: MemoryKind = required_enum(&json!({ "kind": "experience" }), "kind").unwrap();
    assert_eq!(kind, MemoryKind::Experience);
    assert!(required_enum::<MemoryKind>(&json!({}), "kind").is_err());
    assert_eq!(
        optional_enum::<MemoryKind>(&json!({ "kind": null }), "kind").unwrap(),
        None
    );
}

#[test]
fn raw_text_keeps_whitespace_and_may_be_empty() {
    let params = json!({ "text": "  line\n", "content": "" });
    assert_eq!(raw_str(&params, "text").unwrap(), "  line\n");
    assert_eq!(raw_str(&params, "content").unwrap(), "");
    assert_eq!(
        raw_str(&json!({ "text": 1 }), "text").unwrap_err().code,
        codes::BAD_REQUEST
    );
}

#[test]
fn tag_lists_are_strings_only() {
    assert!(string_list(&json!({}), "tags", false).unwrap().is_empty());
    assert!(string_list(&json!({}), "tags", true).is_err());
    assert!(string_list(&json!({ "tags": ["a", 1] }), "tags", false).is_err());
    assert_eq!(
        string_list(&json!({ "tags": ["a", "b"] }), "tags", true).unwrap(),
        vec!["a".to_owned(), "b".to_owned()]
    );
}

#[test]
fn expected_hash_null_means_create() {
    assert_eq!(rules::expected_hash(&json!({})).unwrap(), None);
    assert_eq!(
        rules::expected_hash(&json!({ "expected_hash": null })).unwrap(),
        None
    );
    assert_eq!(
        rules::expected_hash(&json!({ "expected_hash": "sha256:ab" })).unwrap(),
        Some("sha256:ab")
    );
    assert!(rules::expected_hash(&json!({ "expected_hash": 1 })).is_err());
}

#[test]
fn sandbox_actions_are_the_three_literals() {
    for raw in ["install", "repair", "remove"] {
        assert_eq!(
            sandbox_network::action(&json!({ "action": raw }))
                .unwrap()
                .as_str(),
            raw
        );
    }
    assert!(sandbox_network::action(&json!({ "action": "allow" })).is_err());
    assert!(sandbox_network::action(&json!({})).is_err());
}

#[tokio::test]
async fn deletes_need_an_explicit_confirm_before_touching_storage() {
    let cases = [
        (
            methods::MEMORY_DELETE,
            json!({ "id": "m-1", "expected_revision": 1 }),
        ),
        (
            methods::THREAD_MEMORY_DELETE,
            json!({ "thread_id": "t-1", "id": "tm-1", "expected_revision": 1, "confirm": false }),
        ),
    ];
    for (method, params) in cases {
        let error = dispatch(method, &params).await.unwrap_err();
        assert_eq!(
            error.code,
            manage_codes::MANAGE_CONFIRM_REQUIRED,
            "{method}"
        );
    }
}

#[test]
fn settings_changed_reaches_connected_terminals() {
    let mut rx = broadcast::subscribe();
    crate::tui_bridge::settings_write::publish_settings_changed(
        json!({ "section": settings_write::sections::MEMORY, "fields": ["entries"], "initiator": "desktop" }),
    );
    // 别的单测可能同时在广播，挑出本条。
    let mut found = false;
    while let Ok(line) = rx.try_recv() {
        let parsed: Value = serde_json::from_str(&line).unwrap();
        found |= parsed["event"] == settings_write::events::SETTINGS_CHANGED
            && parsed["data"]["section"] == settings_write::sections::MEMORY
            && parsed["data"]["initiator"] == "desktop";
    }
    assert!(found);
}

#[test]
fn new_codes_are_bridge_codes() {
    assert!(settings_write::codes::SANDBOX_NETWORK_UNSUPPORTED.starts_with("TUI_BRIDGE_"));
    assert_eq!(
        sandbox_network::UNSUPPORTED_KEY,
        "tui:sandboxNet.unsupported"
    );
}
