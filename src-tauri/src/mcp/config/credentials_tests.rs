use super::*;
use crate::mcp::config::fingerprint::launch_fingerprint;
use crate::mcp::config::import::parse_import;
use serde_json::json;

fn remote() -> McpServerDraft {
    let mut draft = McpServerDraft::named("api");
    draft.transport = "http".into();
    draft.url = Some("https://mcp.example.com/mcp".into());
    draft.headers.insert(
        "Authorization".into(),
        "${secret:mcp/api/header:authorization}".into(),
    );
    draft.headers.insert(
        "X-Tenant".into(),
        "${secret:mcp/api/header:x-tenant}".into(),
    );
    draft
}

#[test]
fn kind_inference_rules() {
    use McpCredentialKind::*;
    assert_eq!(
        infer_kind(true, "Authorization", Some("Bearer abc")),
        Bearer
    );
    assert_eq!(
        infer_kind(true, "authorization", Some("  bearer abc")),
        Bearer
    );
    assert_eq!(infer_kind(true, "Authorization", Some("Basic abc")), Header);
    assert_eq!(infer_kind(true, "Authorization", None), Header);
    for name in ["X-Api-Key", "api-key", "OPENAI_API_KEY", "x-apikey"] {
        assert_eq!(infer_kind(true, name, Some("k")), ApiKey, "{name}");
    }
    assert_eq!(infer_kind(false, "OPENAI_API_KEY", Some("k")), ApiKey);
    assert_eq!(infer_kind(true, "X-Tenant", Some("t")), Header);
    assert_eq!(infer_kind(false, "GITHUB_TOKEN", Some("ghp")), EnvSecret);
    // Bearer 只认请求头，环境变量叫 AUTHORIZATION 也不是 Bearer。
    assert_eq!(
        infer_kind(false, "AUTHORIZATION", Some("Bearer x")),
        EnvSecret
    );
}

#[test]
fn kinds_fit_keys_and_client_cert_is_reserved() {
    use McpCredentialKind::*;
    assert!(kind_fits(Bearer, "header:authorization"));
    assert!(!kind_fits(Bearer, "header:x-api-key"));
    assert!(!kind_fits(Bearer, "AUTHORIZATION"));
    assert!(kind_fits(Header, "header:x-tenant"));
    assert!(!kind_fits(Header, "TENANT"));
    assert!(kind_fits(ApiKey, "header:x-api-key"));
    assert!(kind_fits(ApiKey, "API_KEY"));
    assert!(kind_fits(EnvSecret, "GITHUB_TOKEN"));
    assert!(!kind_fits(EnvSecret, "header:x"));
    assert!(!kind_fits(ClientCert, "CERT"));
    assert_eq!(
        key_for_new("http", ApiKey, "X-Api-Key").as_deref(),
        Some("header:x-api-key")
    );
    assert_eq!(
        key_for_new("stdio", ApiKey, "my-key").as_deref(),
        Some("MY_KEY")
    );
    assert_eq!(
        key_for_new("http", Bearer, "Authorization").as_deref(),
        Some("header:authorization")
    );
    assert!(key_for_new("http", Header, "bad name").is_none());
    // 旧 HTTP+SSE 也是远程：API Key 走请求头。
    assert_eq!(
        key_for_new("sse", ApiKey, "X-Api-Key").as_deref(),
        Some("header:x-api-key")
    );
    assert_eq!(
        key_for_new("sse", Bearer, "Authorization").as_deref(),
        Some("header:authorization")
    );
}

#[test]
fn sse_import_records_header_metadata_like_http() {
    let text = r#"{ "mcpServers": { "old": { "type": "sse", "url": "https://old.example.com/sse",
        "headers": { "Authorization": "Bearer abc", "X-Api-Key": "k" } } } }"#;
    let parsed = parse_import(text, &HashSet::new());
    assert!(parsed.errors.is_empty(), "{:?}", parsed.errors);
    let draft = &parsed.items[0].item.draft;
    assert_eq!(draft.transport, "sse");
    assert_eq!(
        draft.credentials["header:authorization"].kind,
        McpCredentialKind::Bearer
    );
    assert_eq!(
        draft.credentials["header:x-api-key"].kind,
        McpCredentialKind::ApiKey
    );
    assert_eq!(
        draft.headers["X-Api-Key"],
        "${secret:mcp/old/header:x-api-key}"
    );
    assert!(validate_meta(draft).is_ok());
}

#[test]
fn bearer_value_gets_prefix_once() {
    assert_eq!(
        stored_value(McpCredentialKind::Bearer, " tok "),
        "Bearer tok"
    );
    assert_eq!(
        stored_value(McpCredentialKind::Bearer, "bearer tok"),
        "bearer tok"
    );
    assert_eq!(stored_value(McpCredentialKind::Header, " tok "), " tok ");
}

#[test]
fn metadata_round_trips_through_config_json_and_validation() {
    let mut draft = remote();
    draft.credentials.insert(
        "header:authorization".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::Bearer,
            source: McpCredentialSource::Manual,
            updated_at_ms: Some(7),
        },
    );
    let text = serde_json::to_string(&draft).unwrap();
    assert!(text.contains("\"credentials\""));
    assert!(text.contains("\"bearer\""));
    let back: McpServerDraft = serde_json::from_str(&text).unwrap();
    assert_eq!(back, draft);
    assert!(validate_meta(&back).is_ok());

    let mut wrong = remote();
    wrong.credentials.insert(
        "header:x-tenant".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::Bearer,
            source: McpCredentialSource::Manual,
            updated_at_ms: None,
        },
    );
    assert!(validate_meta(&wrong).is_err());
    let mut cert = remote();
    cert.credentials.insert(
        "header:x-tenant".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::ClientCert,
            source: McpCredentialSource::File,
            updated_at_ms: None,
        },
    );
    assert!(validate_meta(&cert).is_err());
    let mut raw = remote();
    raw.credentials.insert(
        "header:X-Tenant".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::Header,
            source: McpCredentialSource::Manual,
            updated_at_ms: None,
        },
    );
    assert!(validate_meta(&raw).is_err(), "keys are stored canonical");
}

#[test]
fn legacy_r1_config_reads_without_metadata_and_keeps_its_fingerprint() {
    // R1 写入的 config_json 没有 credentials 字段。
    let legacy = json!({
        "name": "api", "transport": "http", "url": "https://mcp.example.com/mcp",
        "headers": { "Authorization": "${secret:mcp/api/header:authorization}" }
    });
    let draft: McpServerDraft = serde_json::from_value(legacy).unwrap();
    assert!(draft.credentials.is_empty());
    // 重新保存后多出 `"credentials":{}`（与空的 headers / extra 一致），读回等价、指纹不变。
    let text = serde_json::to_string(&draft).unwrap();
    let back: McpServerDraft = serde_json::from_str(&text).unwrap();
    assert_eq!(back, draft);
    assert_eq!(
        launch_fingerprint(&back, None),
        launch_fingerprint(&draft, None)
    );
}

#[test]
fn metadata_never_changes_the_fingerprint() {
    let base = launch_fingerprint(&remote(), None);
    let mut tagged = remote();
    for (key, kind, source) in [
        (
            "header:authorization",
            McpCredentialKind::Bearer,
            McpCredentialSource::Imported,
        ),
        (
            "header:x-tenant",
            McpCredentialKind::ApiKey,
            McpCredentialSource::Manual,
        ),
    ] {
        tagged.credentials.insert(
            key.into(),
            McpCredentialMeta {
                kind,
                source,
                updated_at_ms: Some(1),
            },
        );
    }
    assert_eq!(base, launch_fingerprint(&tagged, None));

    let mut local = McpServerDraft::named("gh");
    local.command = Some("npx".into());
    local.env.insert(
        "GITHUB_TOKEN".into(),
        "${secret:mcp/gh/GITHUB_TOKEN}".into(),
    );
    let before = launch_fingerprint(&local, None);
    local.credentials.insert(
        "GITHUB_TOKEN".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::EnvSecret,
            source: McpCredentialSource::Imported,
            updated_at_ms: None,
        },
    );
    assert_eq!(before, launch_fingerprint(&local, None));
}

#[test]
fn view_rows_use_metadata_or_fall_back_to_inference() {
    let mut draft = remote();
    draft.headers.insert(
        "X-Api-Key".into(),
        "${secret:mcp/api/header:x-api-key}".into(),
    );
    draft.credentials.insert(
        "header:x-tenant".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::ApiKey,
            source: McpCredentialSource::Manual,
            updated_at_ms: Some(5),
        },
    );
    let set: HashSet<String> =
        ["header:authorization".to_string(), "header:x-tenant".into()].into();
    let rows = status_rows(&draft, &set, |key| key == "header:authorization");
    let by_key: BTreeMap<_, _> = rows.iter().map(|row| (row.key.as_str(), row)).collect();
    let auth = by_key["header:authorization"];
    assert_eq!(auth.name, "Authorization");
    assert_eq!(
        auth.kind,
        McpCredentialKind::Bearer,
        "legacy value starts with Bearer"
    );
    assert_eq!(auth.source, McpCredentialSource::Unknown);
    assert!(auth.set);
    let tenant = by_key["header:x-tenant"];
    assert_eq!(tenant.kind, McpCredentialKind::ApiKey, "user choice wins");
    assert_eq!(tenant.source, McpCredentialSource::Manual);
    assert_eq!(tenant.updated_at_ms, Some(5));
    let api = by_key["header:x-api-key"];
    assert_eq!(api.kind, McpCredentialKind::ApiKey);
    assert!(!api.set);
}

#[test]
fn import_records_inferred_and_declared_metadata() {
    let text = r#"{ "mcpServers": {
        "api": { "type": "http", "url": "https://x/mcp",
                 "headers": { "Authorization": "Bearer abc", "X-Api-Key": "k", "X-Trace": "1",
                              "X-Token": "raw" },
                 "stabledge": { "credentials": {
                     "header:X-Token": { "kind": "bearer", "source": "manual" },
                     "header:X-Trace": { "kind": "api_key", "source": "manual" },
                     "header:X-Odd": { "kind": "weird" } } } },
        "local": { "command": "npx", "env": { "OPENAI_API_KEY": "sk", "GH_TOKEN": "g", "MODE": "m" },
                   "stabledge": { "credentials": { "MODE": { "kind": "env_secret" } } } }
    } }"#;
    let parsed = parse_import(text, &HashSet::new());
    assert!(parsed.errors.is_empty(), "{:?}", parsed.errors);
    let api = &parsed.items[0];
    let meta = &api.item.draft.credentials;
    assert_eq!(meta["header:authorization"].kind, McpCredentialKind::Bearer);
    assert_eq!(
        meta["header:authorization"].source,
        McpCredentialSource::Imported
    );
    assert_eq!(meta["header:x-api-key"].kind, McpCredentialKind::ApiKey);
    assert_eq!(meta["header:x-trace"].kind, McpCredentialKind::ApiKey);
    assert_eq!(meta["header:x-trace"].source, McpCredentialSource::Manual);
    // 声明的 Bearer 不适用于 X-Token：丢弃声明并改为推断。
    assert_eq!(meta["header:x-token"].kind, McpCredentialKind::Header);
    assert!(api.item.warnings.iter().any(|w| w.contains("header:X-Odd")));
    assert!(api
        .item
        .warnings
        .iter()
        .any(|w| w.contains("header:x-token")));
    let local = &parsed.items[1];
    let meta = &local.item.draft.credentials;
    assert_eq!(meta["OPENAI_API_KEY"].kind, McpCredentialKind::ApiKey);
    assert_eq!(meta["GH_TOKEN"].kind, McpCredentialKind::EnvSecret);
    // 声明过的普通变量也移入钥匙串。
    assert_eq!(meta["MODE"].kind, McpCredentialKind::EnvSecret);
    assert_eq!(local.item.draft.env["MODE"], "${secret:mcp/local/MODE}");
    let preview = serde_json::to_string(&parsed.preview()).unwrap();
    for value in ["Bearer abc", "\"sk\"", "\"raw\""] {
        assert!(!preview.contains(value), "{value}");
    }
}

#[test]
fn import_adds_bearer_prefix_for_declared_bearer() {
    let text = r#"{ "mcpServers": { "api": { "type": "http", "url": "https://x/mcp",
        "headers": { "Authorization": "tok-only" },
        "stabledge": { "credentials": { "header:authorization": { "kind": "bearer" } } } } } }"#;
    let parsed = parse_import(text, &HashSet::new());
    let secrets: BTreeMap<_, _> = parsed.items[0].secrets.iter().cloned().collect();
    assert_eq!(secrets["header:authorization"], "Bearer tok-only");
    let meta = &parsed.items[0].item.draft.credentials["header:authorization"];
    assert_eq!(
        meta.source,
        McpCredentialSource::Imported,
        "source defaults to imported"
    );
}
