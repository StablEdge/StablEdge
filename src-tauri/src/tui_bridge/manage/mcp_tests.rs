//! MCP 视图（详情、工具、日志）、配置表单合并、CLI 探测输出整形（纯函数）。

use serde_json::{json, Value};

use super::*;
use crate::mcp::types::McpServerDraft;
use crate::tui_bridge::manage::mcp_config::apply;
use crate::tui_bridge::mode::keys::BAD_PARAM;
use crate::tui_bridge::protocol::codes;

fn detail(trusted: Value) -> Value {
    json!({
        "summary": {
            "id": "srv-1", "name": "files", "status": "ready", "enabled": true,
            "toolCount": 4, "newToolCount": 1, "changedToolCount": 2,
            "lastError": {"code": "MCP_X", "message": "boom", "extra": 1},
        },
        "trustCard": {
            "fingerprint": "fp-1", "transport": "stdio", "tier": "local",
            "resolvedCommand": "/bin/files", "args": ["--root", "."],
            "envNames": ["TOKEN_NAME"], "headerNames": ["X-Header"],
            "env": {"TOKEN_NAME": "should-not-leak"},
            "dangers": [{"kind": "network", "detail": "d", "extra": true}],
            "problems": [],
        },
        "trustedFingerprint": trusted,
        "record": {"draft": {
            "name": "files", "transport": "stdio", "command": "/bin/files",
            "args": ["--root", "."], "env": {"TOKEN_NAME": "should-not-leak"},
            "headers": {"X-Header": "should-not-leak"},
        }},
        "secrets": [{"key": "k1", "name": "TOKEN_NAME", "set": true, "value": "should-not-leak"}],
    })
}

#[test]
fn detail_view_carries_names_but_never_values() {
    let view = detail_view(&detail(json!("fp-1")));
    assert_eq!(view["item"]["id"], "srv-1");
    assert_eq!(view["transport"], "stdio");
    assert_eq!(view["command"], "/bin/files");
    assert_eq!(view["env_names"], json!(["TOKEN_NAME"]));
    assert_eq!(view["header_names"], json!(["X-Header"]));
    assert_eq!(view["tools_pending"], 3);
    assert_eq!(view["trusted"], true);
    assert_eq!(
        view["secrets"],
        json!([{"key": "k1", "name": "TOKEN_NAME", "set": true}])
    );
    assert_eq!(view["dangers"], json!([{"kind": "network", "detail": "d"}]));
    assert_eq!(
        view["last_error"],
        json!({"code": "MCP_X", "message": "boom"})
    );
    assert_eq!(view["config"]["args"], json!(["--root", "."]));
    assert!(!view.to_string().contains("should-not-leak"));
}

#[test]
fn trust_needs_the_same_fingerprint() {
    assert_eq!(detail_view(&detail(json!("fp-old")))["trusted"], false);
    assert_eq!(detail_view(&detail(Value::Null))["trusted"], false);
}

#[test]
fn tool_view_marks_new_and_changed_as_pending() {
    for (state, pending) in [("new", true), ("changed", true), ("accepted", false)] {
        let view = tool_view(
            &json!({"name": "read", "enabled": true, "state": state, "approvalState": "auto"}),
        );
        assert_eq!(view["pending"], pending, "{state}");
        assert_eq!(view["approval_state"], "auto");
    }
}

#[test]
fn log_lines_keep_the_tail_and_cap_each_line() {
    let long = "x".repeat(LOG_LINE_MAX_CHARS + 50);
    let logs = json!({
        "stderr": ["first", long],
        "events": [{"kind": "start", "message": "up"}],
        "recentCalls": [{"tool": "read", "durationMs": 12, "approval": "auto", "errorCode": ""}],
    });
    let all = log_lines(&logs, LOG_TAIL_MAX);
    assert_eq!(all.len(), 4);
    assert_eq!(all[0], "first");
    assert!(all[1].chars().count() < long.chars().count());
    assert_eq!(all[2], "[start] up");
    assert!(all[3].starts_with("read 12ms auto"));

    let tail = log_lines(&logs, 2);
    assert_eq!(tail, all[2..]);
    assert!(log_lines(&json!({}), LOG_TAIL_DEFAULT).is_empty());
}

#[test]
fn tool_names_must_be_strings() {
    assert_eq!(tool_names(&json!({})).expect("none"), None);
    assert_eq!(
        tool_names(&json!({"tools": ["a", "b"]})).expect("list"),
        Some(vec!["a".to_owned(), "b".to_owned()])
    );
    let error = tool_names(&json!({"tools": ["a", 1]})).expect_err("bad");
    assert_eq!(error.detail.message_key.as_deref(), Some(BAD_PARAM));
}

#[test]
fn form_only_overwrites_given_fields() {
    let mut base = McpServerDraft::named("files");
    base.command = Some("/bin/files".to_owned());
    base.env.insert("KEEP".to_owned(), "kept".to_owned());
    base.tool_timeout_sec = 77;

    let draft = apply(
        base.clone(),
        &json!({"args": ["-v"], "description": "  说明  ", "url": null}),
    )
    .expect("apply");
    assert_eq!(draft.args, ["-v"]);
    assert_eq!(draft.description.as_deref(), Some("说明"));
    assert_eq!(draft.command, base.command);
    assert_eq!(draft.env, base.env);
    assert_eq!(draft.tool_timeout_sec, 77);
    assert_eq!(draft.name, "files");

    let cleared = apply(base, &json!({"command": "", "name": "renamed"})).expect("apply");
    assert_eq!(cleared.command, None);
    assert_eq!(cleared.name, "renamed");
}

#[test]
fn form_rejects_empty_required_fields_and_bad_types() {
    let base = McpServerDraft::named("files");
    for config in [
        json!({"name": "  "}),
        json!({"transport": ""}),
        json!({"args": "a b"}),
        json!({"args": ["a", 2]}),
        json!({"cwd": 3}),
    ] {
        let error = apply(base.clone(), &config).expect_err("rejected");
        assert_eq!(error.code, codes::BAD_REQUEST, "{config}");
    }
}

#[test]
fn probe_stderr_keeps_the_last_lines() {
    let raw: String = (1..=20).map(|n| format!("line {n}\n\n")).collect();
    let tail = super::super::cli::stderr_tail(raw.as_bytes());
    let lines: Vec<&str> = tail.lines().collect();
    assert_eq!(lines.len(), 12);
    assert_eq!(lines.first(), Some(&"line 9"));
    assert_eq!(lines.last(), Some(&"line 20"));
    assert!(super::super::cli::stderr_tail(b"").is_empty());
}
