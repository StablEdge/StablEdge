use super::*;

fn url(raw: &str) -> Url {
    Url::parse(raw).unwrap()
}

fn as_meta(issuer: &str) -> AuthServerMetadata {
    AuthServerMetadata {
        issuer: issuer.to_owned(),
        authorization_endpoint: format!("{issuer}/authorize"),
        token_endpoint: format!("{issuer}/token"),
        registration_endpoint: Some(format!("{issuer}/register")),
        revocation_endpoint: None,
        code_challenge_methods_supported: vec!["S256".into()],
        authorization_response_iss_parameter_supported: false,
    }
}

#[test]
fn bearer_challenge_params_are_parsed() {
    let header = r#"Bearer realm="mcp", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="read write", error="invalid_token""#;
    let challenge = parse_www_authenticate(header).unwrap();
    assert_eq!(
        challenge.resource_metadata.as_deref(),
        Some("https://mcp.example.com/.well-known/oauth-protected-resource/mcp")
    );
    assert_eq!(challenge.scope.as_deref(), Some("read write"));
    assert_eq!(challenge.error.as_deref(), Some("invalid_token"));
}

#[test]
fn bearer_is_found_among_several_challenges_and_case_insensitively() {
    let header =
        r#"Basic realm="x", bearer error=invalid_token, resource_metadata="https://a.example/rm""#;
    let challenge = parse_www_authenticate(header).unwrap();
    assert_eq!(challenge.error.as_deref(), Some("invalid_token"));
    assert_eq!(
        challenge.resource_metadata.as_deref(),
        Some("https://a.example/rm")
    );
    // Basic 的参数不会串到 Bearer 里。
    let only_basic = parse_www_authenticate(r#"Basic realm="x", scope="s""#);
    assert_eq!(only_basic, None);
    // 参数在 Bearer 之后才算 Bearer 的；后面的质询不串回来。
    let header = r#"Bearer scope="a", Digest scope="b""#;
    assert_eq!(
        parse_www_authenticate(header).unwrap().scope.as_deref(),
        Some("a")
    );
}

#[test]
fn quoted_values_handle_escapes_and_bare_bearer() {
    let challenge = parse_www_authenticate(r#"Bearer scope="a \"b\" c""#).unwrap();
    assert_eq!(challenge.scope.as_deref(), Some(r#"a "b" c"#));
    assert_eq!(parse_www_authenticate("Bearer"), Some(Challenge::default()));
    assert_eq!(parse_www_authenticate(""), None);
    assert_eq!(parse_www_authenticate("\"\"==,,"), None);
}

#[test]
fn protected_resource_urls_prefer_challenge_then_path_then_root() {
    let server = url("https://mcp.example.com/v1/mcp?x=1");
    let challenge = Challenge {
        resource_metadata: Some("https://meta.example.com/rm".into()),
        ..Challenge::default()
    };
    let urls: Vec<String> = protected_resource_urls(&server, Some(&challenge))
        .iter()
        .map(Url::to_string)
        .collect();
    assert_eq!(
        urls,
        vec![
            "https://meta.example.com/rm",
            "https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp",
            "https://mcp.example.com/.well-known/oauth-protected-resource",
        ]
    );
    let root = protected_resource_urls(&url("https://mcp.example.com/"), None);
    assert_eq!(root.len(), 1);
}

#[test]
fn authorization_server_urls_follow_the_spec_order() {
    let with_path: Vec<String> =
        authorization_server_urls(&url("https://auth.example.com/tenant1"))
            .iter()
            .map(Url::to_string)
            .collect();
    assert_eq!(
        with_path,
        vec![
            "https://auth.example.com/.well-known/oauth-authorization-server/tenant1",
            "https://auth.example.com/.well-known/openid-configuration/tenant1",
            "https://auth.example.com/tenant1/.well-known/openid-configuration",
        ]
    );
    let root: Vec<String> = authorization_server_urls(&url("https://auth.example.com"))
        .iter()
        .map(Url::to_string)
        .collect();
    assert_eq!(
        root,
        vec![
            "https://auth.example.com/.well-known/oauth-authorization-server",
            "https://auth.example.com/.well-known/openid-configuration",
        ]
    );
}

#[test]
fn auth_server_metadata_is_validated() {
    let rules = McpOutboundRules::new(false);
    let issuer = "https://auth.example.com";
    assert!(validate_auth_server(&as_meta(issuer), issuer, &rules).is_ok());
    assert!(validate_auth_server(&as_meta(issuer), "https://auth.example.com/", &rules).is_ok());
    assert_eq!(
        validate_auth_server(&as_meta(issuer), "https://evil.example.com", &rules),
        Err("issuer mismatch")
    );
    let mut plain = as_meta(issuer);
    plain.code_challenge_methods_supported = vec!["plain".into()];
    assert!(validate_auth_server(&plain, issuer, &rules).is_err());
    let mut missing = as_meta(issuer);
    missing.code_challenge_methods_supported.clear();
    assert!(validate_auth_server(&missing, issuer, &rules).is_err());
    let mut insecure = as_meta(issuer);
    insecure.token_endpoint = "http://auth.example.com/token".into();
    assert!(validate_auth_server(&insecure, issuer, &rules).is_err());
    // 回环 http 按远程 MCP 的出站规则放行（本机开发服务器）。
    let local = "http://127.0.0.1:9000";
    assert!(validate_auth_server(&as_meta(local), local, &rules).is_ok());
}

#[test]
fn metadata_parses_with_unknown_fields() {
    let raw = r#"{"issuer":"https://a.example","authorization_endpoint":"https://a.example/auth",
        "token_endpoint":"https://a.example/token","code_challenge_methods_supported":["S256"],
        "grant_types_supported":["authorization_code"],"x-extra":1}"#;
    let meta: AuthServerMetadata = serde_json::from_str(raw).unwrap();
    assert_eq!(meta.registration_endpoint, None);
    let rm: ResourceMetadata = serde_json::from_str(
        r#"{"resource":"https://m.example/mcp","authorization_servers":["https://a.example"]}"#,
    )
    .unwrap();
    assert_eq!(rm.authorization_servers, vec!["https://a.example"]);
}

#[test]
fn resource_must_share_the_server_origin() {
    let server = url("https://mcp.example.com/mcp");
    let ok = ResourceMetadata {
        resource: Some("https://mcp.example.com/mcp".into()),
        ..ResourceMetadata::default()
    };
    assert!(validate_resource(&ok, &server).is_ok());
    let other = ResourceMetadata {
        resource: Some("https://other.example.com/mcp".into()),
        ..ResourceMetadata::default()
    };
    assert!(validate_resource(&other, &server).is_err());
    assert!(validate_resource(&ResourceMetadata::default(), &server).is_ok());
}

#[test]
fn scope_and_resource_selection_follow_priority() {
    let server = url("https://mcp.example.com/mcp?k=v");
    let challenge = Challenge {
        scope: Some("from-challenge".into()),
        ..Challenge::default()
    };
    let meta = ResourceMetadata {
        resource: Some("https://mcp.example.com/mcp".into()),
        scopes_supported: vec!["a".into(), "b".into()],
        ..ResourceMetadata::default()
    };
    let mut config = McpOAuthConfig::default();
    assert_eq!(
        select_scope(&config, None, Some(&meta)).as_deref(),
        Some("a b")
    );
    assert_eq!(
        select_scope(&config, Some(&challenge), Some(&meta)).as_deref(),
        Some("from-challenge")
    );
    assert_eq!(select_scope(&config, None, None), None);
    config.scopes = vec!["x".into(), "y".into()];
    assert_eq!(
        select_scope(&config, Some(&challenge), Some(&meta)).as_deref(),
        Some("x y")
    );

    assert_eq!(
        select_resource(&config, Some(&meta), &server),
        "https://mcp.example.com/mcp"
    );
    assert_eq!(
        select_resource(&config, None, &server),
        "https://mcp.example.com/mcp"
    );
    config.resource = Some("https://mcp.example.com/".into());
    assert_eq!(
        select_resource(&config, Some(&meta), &server),
        "https://mcp.example.com/"
    );
}
