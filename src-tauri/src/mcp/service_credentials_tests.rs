use super::*;
use crate::mcp::config::credentials::status_rows;
use std::collections::HashSet;

fn remote() -> McpServerDraft {
    let mut draft = McpServerDraft::named("api");
    draft.transport = "http".into();
    draft.url = Some("https://mcp.example.com/mcp".into());
    draft.headers.insert(
        "Authorization".into(),
        "${secret:mcp/api/header:authorization}".into(),
    );
    draft
}

fn row(
    key: Option<&str>,
    name: &str,
    kind: McpCredentialKind,
    value: Option<&str>,
) -> McpCredentialInput {
    McpCredentialInput {
        key: key.map(str::to_owned),
        name: name.into(),
        kind,
        value: value.map(str::to_owned),
        cert_path: None,
        key_path: None,
    }
}

const NOW: i64 = 42;

#[test]
fn bearer_shortcut_assembles_header_value() {
    let planned = plan(
        remote(),
        vec![row(
            Some("header:authorization"),
            "Authorization",
            McpCredentialKind::Bearer,
            Some(" tok-1 "),
        )],
        &[],
        NOW,
        |_| false,
    )
    .unwrap();
    assert_eq!(
        planned.writes,
        vec![("header:authorization".to_owned(), "Bearer tok-1".to_owned())]
    );
    let meta = &planned.draft.credentials["header:authorization"];
    assert_eq!(meta.kind, McpCredentialKind::Bearer);
    assert_eq!(meta.source, McpCredentialSource::Manual);
    assert_eq!(meta.updated_at_ms, Some(NOW));
    // 只改值：配置里的请求头和引用不变。
    assert_eq!(planned.draft.headers, remote().headers);
}

#[test]
fn new_rows_add_references_and_removed_rows_drop_them() {
    let planned = plan(
        remote(),
        vec![row(None, "X-Api-Key", McpCredentialKind::ApiKey, Some("k"))],
        &["header:authorization".into()],
        NOW,
        |_| false,
    )
    .unwrap();
    assert_eq!(
        planned.draft.headers["X-Api-Key"],
        "${secret:mcp/api/header:x-api-key}"
    );
    assert!(!planned.draft.headers.contains_key("Authorization"));
    assert_eq!(planned.deletes, vec!["header:authorization".to_owned()]);
    assert!(!planned
        .draft
        .credentials
        .contains_key("header:authorization"));

    let mut local = McpServerDraft::named("gh");
    local.command = Some("npx".into());
    local.env.insert("LOG_LEVEL".into(), "info".into());
    let planned = plan(
        local,
        vec![row(
            None,
            "GITHUB_TOKEN",
            McpCredentialKind::EnvSecret,
            Some("ghp"),
        )],
        &[],
        NOW,
        |_| false,
    )
    .unwrap();
    assert_eq!(
        planned.draft.env["GITHUB_TOKEN"],
        "${secret:mcp/gh/GITHUB_TOKEN}"
    );
    assert_eq!(planned.draft.env["LOG_LEVEL"], "info");
}

/// 旧 HTTP+SSE 远程与 http 走同一条路径：API Key / 自定义请求头落成 `header:*` 键和请求头引用。
#[test]
fn sse_servers_save_credentials_as_headers() {
    let mut sse = remote();
    sse.transport = "sse".into();
    sse.url = Some("https://old.example.com/sse".into());
    let planned = plan(
        sse,
        vec![
            row(None, "X-Api-Key", McpCredentialKind::ApiKey, Some("k")),
            row(None, "X-Tenant", McpCredentialKind::Header, Some("t")),
            row(
                Some("header:authorization"),
                "Authorization",
                McpCredentialKind::Bearer,
                Some("tok"),
            ),
        ],
        &[],
        NOW,
        |_| false,
    )
    .unwrap();
    assert_eq!(
        planned.draft.headers["X-Api-Key"],
        "${secret:mcp/api/header:x-api-key}"
    );
    assert_eq!(
        planned.draft.headers["X-Tenant"],
        "${secret:mcp/api/header:x-tenant}"
    );
    assert!(planned.draft.env.is_empty(), "sse never uses env slots");
    assert!(planned
        .writes
        .contains(&("header:authorization".to_owned(), "Bearer tok".to_owned())));
    assert_eq!(
        planned.draft.credentials["header:x-api-key"].kind,
        McpCredentialKind::ApiKey
    );
}

#[test]
fn type_change_without_value_keeps_source_and_guards_bearer() {
    let mut draft = remote();
    draft.credentials.insert(
        "header:authorization".into(),
        McpCredentialMeta {
            kind: McpCredentialKind::Header,
            source: McpCredentialSource::Imported,
            updated_at_ms: Some(1),
        },
    );
    let as_api = plan(
        draft.clone(),
        vec![row(
            Some("header:authorization"),
            "Authorization",
            McpCredentialKind::ApiKey,
            None,
        )],
        &[],
        NOW,
        |_| false,
    )
    .unwrap();
    let meta = &as_api.draft.credentials["header:authorization"];
    assert_eq!(meta.kind, McpCredentialKind::ApiKey);
    assert_eq!(meta.source, McpCredentialSource::Imported);
    assert_eq!(meta.updated_at_ms, Some(1));
    assert!(as_api.writes.is_empty());

    let to_bearer = vec![row(
        Some("header:authorization"),
        "Authorization",
        McpCredentialKind::Bearer,
        None,
    )];
    assert!(plan(draft.clone(), to_bearer.clone(), &[], NOW, |_| false).is_err());
    assert!(plan(draft, to_bearer, &[], NOW, |_| true).is_ok());
}

#[test]
fn mismatched_and_reserved_kinds_are_rejected() {
    for bad in [
        row(None, "X-Tenant", McpCredentialKind::Bearer, Some("t")),
        row(None, "X-Cert", McpCredentialKind::ClientCert, Some("c")),
        row(None, "bad name", McpCredentialKind::Header, Some("v")),
        row(None, "Mcp-Session-Id", McpCredentialKind::Header, Some("v")),
    ] {
        assert!(
            plan(remote(), vec![bad.clone()], &[], NOW, |_| false).is_err(),
            "{bad:?}"
        );
    }
}

/// 客户端证书行不写钥匙串；换证书改指纹；删除只清配置里的引用，不删钥匙串。
#[test]
fn client_cert_rows_live_in_config_only() {
    use crate::mcp::config::fingerprint::launch_fingerprint;
    let dir = tempfile::tempdir().unwrap();
    let pki = crate::mcp::test_pki::generate(dir.path());
    let mut cert = row(None, "", McpCredentialKind::ClientCert, None);
    cert.cert_path = Some(crate::mcp::test_pki::s(&pki.client_bundle).to_owned());
    let planned = plan(remote(), vec![cert], &[], NOW, |_| false).unwrap();
    assert!(planned.writes.is_empty() && planned.deletes.is_empty());
    assert!(planned.draft.client_cert.is_some());
    assert_ne!(
        launch_fingerprint(&remote(), None),
        launch_fingerprint(&planned.draft, None)
    );
    let removed = plan(planned.draft, vec![], &["CLIENT_CERT".into()], NOW, |_| {
        false
    })
    .unwrap();
    assert!(removed.draft.client_cert.is_none());
    assert!(
        removed.deletes.is_empty(),
        "nothing to delete from the keyring"
    );
    assert_eq!(
        launch_fingerprint(&remote(), None),
        launch_fingerprint(&removed.draft, None)
    );
}

#[test]
fn value_only_changes_keep_the_fingerprint() {
    let base = crate::mcp::config::fingerprint::launch_fingerprint(&remote(), None);
    let planned = plan(
        remote(),
        vec![row(
            Some("header:authorization"),
            "Authorization",
            McpCredentialKind::Bearer,
            Some("t"),
        )],
        &[],
        NOW,
        |_| false,
    )
    .unwrap();
    assert_eq!(
        base,
        crate::mcp::config::fingerprint::launch_fingerprint(&planned.draft, None)
    );
}

#[test]
fn status_view_never_carries_values() {
    let planned = plan(
        remote(),
        vec![row(
            Some("header:authorization"),
            "Authorization",
            McpCredentialKind::Bearer,
            Some("super-secret-token"),
        )],
        &[],
        NOW,
        |_| false,
    )
    .unwrap();
    let set: HashSet<String> = ["header:authorization".to_string()].into();
    let rows = status_rows(&planned.draft, &set, |_| true);
    let text = serde_json::to_string(&rows).unwrap();
    assert!(!text.contains("super-secret-token"));
    assert!(!text.contains("Bearer "));
    let config = serde_json::to_string(&planned.draft).unwrap();
    assert!(
        !config.contains("super-secret-token"),
        "value never lands in config_json"
    );
    assert_eq!(rows[0].kind, McpCredentialKind::Bearer);
    assert_eq!(rows[0].source, McpCredentialSource::Manual);
}
