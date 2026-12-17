use super::*;
use base64::Engine;

fn none() -> HashSet<String> {
    HashSet::new()
}

#[test]
fn claude_desktop_config_with_plain_secret() {
    let text = r#"{ "mcpServers": {
        "Everything": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-everything"],
                        "env": { "LOG_LEVEL": "info", "OPENAI_API_KEY": "sk-live-123" } }
    } }"#;
    let parsed = parse_import(text, &none());
    assert!(parsed.errors.is_empty(), "{:?}", parsed.errors);
    let item = &parsed.items[0];
    assert_eq!(item.item.name, "everything");
    assert!(item.item.renamed);
    assert_eq!(item.item.draft.transport, "stdio");
    assert_eq!(item.item.draft.env["LOG_LEVEL"], "info");
    assert_eq!(
        item.item.draft.env["OPENAI_API_KEY"],
        "${secret:mcp/everything/OPENAI_API_KEY}"
    );
    assert_eq!(
        item.secrets,
        vec![("OPENAI_API_KEY".into(), "sk-live-123".into())]
    );
    assert_eq!(item.item.secret_keys, vec!["OPENAI_API_KEY"]);
    let preview = serde_json::to_string(&parsed.preview()).unwrap();
    assert!(!preview.contains("sk-live-123"));
}

#[test]
fn claude_code_remote_and_variable_refs_are_kept() {
    let text = r#"{ "mcpServers": {
        "github": { "type": "http", "url": "https://api.githubcopilot.com/mcp/",
                    "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" } },
        "local": { "command": "uvx", "args": ["mcp-server-time"], "env": { "TZ": "${TZ:-UTC}" },
                   "stabledge": { "toolTimeoutSec": 9999, "approval": "writes", "disabledTools": ["x"] } }
    } }"#;
    let parsed = parse_import(text, &none());
    let github = &parsed.items[0].item;
    assert_eq!(github.draft.transport, "http");
    assert_eq!(
        github.draft.headers["Authorization"],
        "Bearer ${GITHUB_TOKEN}"
    );
    assert!(
        github.unsupported.is_empty(),
        "Streamable HTTP is supported: {:?}",
        github.unsupported
    );
    let local = &parsed.items[1].item;
    assert_eq!(local.draft.env["TZ"], "${TZ:-UTC}");
    assert_eq!(local.draft.tool_timeout_sec, 600);
    assert_eq!(local.draft.approval, "writes");
    assert_eq!(local.draft.disabled_tools, vec!["x"]);
    assert!(local.warnings.iter().any(|w| w.contains("clamped")));
}

#[test]
fn cursor_config_and_deeplink() {
    let text = r#"{ "mcpServers": { "fs": { "command": "npx", "args": ["${env:HOME}"],
        "auth": { "CLIENT_ID": "abc" } } } }"#;
    let parsed = parse_import(text, &none());
    let item = &parsed.items[0].item;
    assert!(item.unsupported.contains(&"auth".to_string()));
    assert!(item.draft.extra.contains_key("auth"));

    let config = base64::engine::general_purpose::STANDARD
        .encode(r#"{"command":"npx","args":["-y","pkg@1.0.0"]}"#);
    let link = format!("cursor://anysphere.cursor-deeplink/mcp/install?name=Pkg&config={config}");
    let parsed = parse_import(&link, &none());
    assert!(parsed.errors.is_empty(), "{:?}", parsed.errors);
    assert_eq!(parsed.items[0].item.name, "pkg");
}

#[test]
fn vscode_servers_and_link() {
    let text = r#"{ "inputs": [], "servers": {
        "Git": { "type": "stdio", "command": "uvx", "args": ["mcp-server-git"],
                 "envFile": "${workspaceFolder}/.env", "sandbox": {} } } }"#;
    let parsed = parse_import(text, &none());
    let item = &parsed.items[0].item;
    assert_eq!(item.name, "git");
    assert_eq!(
        item.draft.env_file.as_deref(),
        Some("${workspaceFolder}/.env")
    );
    assert!(item.unsupported.contains(&"sandbox".to_string()));

    let link = format!(
        "vscode:mcp/install?{}",
        urlencoding::encode(r#"{"name":"time","command":"uvx","args":["mcp-server-time"]}"#)
    );
    let parsed = parse_import(&link, &none());
    assert_eq!(parsed.items[0].item.name, "time");
}

#[test]
fn snippets_conflicts_and_errors() {
    let taken: HashSet<String> = ["memory".to_string()].into();
    let parsed = parse_import(r#"{ "memory": { "command": "npx" } }"#, &taken);
    assert_eq!(parsed.items[0].item.name, "memory-2");
    assert!(parsed.items[0].item.conflict);

    let parsed = parse_import(r#"{ "command": "node", "args": ["s.js"] }"#, &none());
    assert_eq!(parsed.items[0].item.name, "server");

    assert!(!parse_import("not json", &none()).errors.is_empty());
    assert!(!parse_import(
        r#"{ "mcpServers": { "x": { "type": "ws", "url": "u" } } }"#,
        &none()
    )
    .errors
    .is_empty());
    assert!(!parse_import(
        r#"{ "mcpServers": { "x": { "args": [] , "type":"stdio"} } }"#,
        &none()
    )
    .errors
    .is_empty());
}

#[test]
fn bearer_header_literal_is_moved_to_keyring() {
    let text = r#"{ "mcpServers": { "api": { "type": "http", "url": "https://x/mcp",
        "headers": { "Authorization": "Bearer abc", "X-Trace": "1" } } } }"#;
    let parsed = parse_import(text, &none());
    let item = &parsed.items[0];
    assert_eq!(
        item.item.draft.headers["Authorization"],
        "${secret:mcp/api/header:authorization}"
    );
    // 请求头值一律进钥匙串，配置里只留头名与引用。
    assert_eq!(
        item.item.draft.headers["X-Trace"],
        "${secret:mcp/api/header:x-trace}"
    );
    let secrets: std::collections::BTreeMap<_, _> = item.secrets.iter().cloned().collect();
    assert_eq!(secrets["header:authorization"], "Bearer abc");
    assert_eq!(secrets["header:x-trace"], "1");
    assert!(item
        .item
        .secret_keys
        .contains(&"header:authorization".to_string()));
    let preview = serde_json::to_string(&parsed.preview()).unwrap();
    assert!(!preview.contains("Bearer abc"));
}

#[test]
fn header_and_env_slots_do_not_collide() {
    let text = r#"{ "mcpServers": { "api": { "type": "http", "url": "https://x/mcp",
        "env": { "AUTHORIZATION": "env-secret" },
        "headers": { "Authorization": "Bearer abc" } } } }"#;
    let parsed = parse_import(text, &none());
    let keys = &parsed.items[0].item.secret_keys;
    assert!(keys.contains(&"AUTHORIZATION".to_string()));
    assert!(keys.contains(&"header:authorization".to_string()));
}

#[test]
fn remote_import_reads_stabledge_fields_and_legacy_sse() {
    let text = r#"{ "mcpServers": {
        "lan": { "type": "streamable-http", "url": "https://nas.lan/mcp",
                 "stabledge": { "noSystemProxy": true, "allowPrivateNetwork": true } },
        "old": { "type": "sse", "url": "https://old.example.com/sse",
                 "headers": { "Authorization": "Bearer abc" } },
        "bad": { "type": "http" },
        "bad_sse": { "type": "sse" }
    } }"#;
    let parsed = parse_import(text, &none());
    let lan = &parsed.items[0].item;
    assert_eq!(lan.draft.transport, "http");
    assert!(lan.draft.no_system_proxy);
    assert!(lan.draft.allow_private_network);
    let old = &parsed.items[1].item;
    assert_eq!(old.draft.transport, "sse");
    assert!(old.unsupported.is_empty(), "{:?}", old.unsupported);
    assert!(old
        .secret_keys
        .contains(&"header:authorization".to_string()));
    assert!(parsed.errors.iter().any(|e| e.starts_with("bad:")));
    assert!(parsed
        .errors
        .iter()
        .any(|e| e.starts_with("bad_sse:") && e.contains("sse server needs `url`")));
}
