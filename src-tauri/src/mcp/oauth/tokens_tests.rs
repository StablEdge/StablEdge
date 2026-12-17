use super::*;

fn stored() -> StoredToken {
    StoredToken {
        access_token: "at-old".into(),
        refresh_token: Some("rt-old".into()),
        expires_at_ms: Some(1_000_000),
        scope: Some("read".into()),
        token_endpoint: "https://auth.example.com/token".into(),
        revocation_endpoint: None,
        resource: "https://mcp.example.com/mcp".into(),
        client_id: "c1".into(),
        client_secret: None,
        issuer: "https://auth.example.com".into(),
        obtained_at_ms: 0,
        refresh_lost_at_ms: Some(5),
    }
}

#[test]
fn bearer_token_response_is_parsed() {
    let body = br#"{"access_token":"at","token_type":"Bearer","expires_in":3600,"refresh_token":"rt","scope":"a b"}"#;
    let TokenOutcome::Token(token) = parse_token_response(200, body) else {
        panic!("expected a token");
    };
    assert_eq!(token.access_token, "at");
    assert_eq!(token.refresh_token.as_deref(), Some("rt"));
    assert_eq!(token.expires_in_sec, Some(3600));
    assert_eq!(token.scope.as_deref(), Some("a b"));
    // expires_in 是字符串也认；非正数忽略。
    let body = br#"{"access_token":"at","token_type":"bearer","expires_in":"60"}"#;
    let TokenOutcome::Token(token) = parse_token_response(200, body) else {
        panic!("expected a token");
    };
    assert_eq!(token.expires_in_sec, Some(60));
    let body = br#"{"access_token":"at","token_type":"bearer","expires_in":-1}"#;
    let TokenOutcome::Token(token) = parse_token_response(200, body) else {
        panic!("expected a token");
    };
    assert_eq!(token.expires_in_sec, None);
}

#[test]
fn non_bearer_or_broken_success_is_malformed() {
    for body in [
        br#"{"access_token":"at","token_type":"mac"}"#.as_slice(),
        br#"{"access_token":"at"}"#,
        br#"{"token_type":"Bearer"}"#,
        br#"{"access_token":"","token_type":"Bearer"}"#,
        b"not json",
    ] {
        assert_eq!(parse_token_response(200, body), TokenOutcome::Malformed);
    }
}

#[test]
fn errors_are_classified_without_server_text() {
    let body =
        br#"{"error":"invalid_grant","error_description":"refresh token rt-secret revoked"}"#;
    assert_eq!(
        parse_token_response(400, body),
        TokenOutcome::Rejected {
            code: "invalid_grant".into()
        }
    );
    assert_eq!(
        parse_token_response(401, b"nope"),
        TokenOutcome::Rejected {
            code: "http_401".into()
        }
    );
    assert_eq!(
        parse_token_response(503, b"down"),
        TokenOutcome::Unavailable
    );
    let rejected = format!("{:?}", parse_token_response(400, body));
    assert!(!rejected.contains("rt-secret"));
}

#[test]
fn rotation_keeps_old_refresh_when_absent_and_clears_lost_marker() {
    let old = stored();
    let next = old.rotated(
        TokenResponse {
            access_token: "at-new".into(),
            refresh_token: None,
            expires_in_sec: Some(60),
            scope: None,
        },
        2_000,
    );
    assert_eq!(next.access_token, "at-new");
    assert_eq!(next.refresh_token.as_deref(), Some("rt-old"));
    assert_eq!(next.expires_at_ms, Some(62_000));
    assert_eq!(next.scope.as_deref(), Some("read"));
    assert_eq!(next.refresh_lost_at_ms, None);
    assert_eq!(next.token_endpoint, old.token_endpoint);
    let rotated = old.rotated(
        TokenResponse {
            access_token: "at-3".into(),
            refresh_token: Some("rt-3".into()),
            expires_in_sec: None,
            scope: Some("write".into()),
        },
        3_000,
    );
    assert_eq!(rotated.refresh_token.as_deref(), Some("rt-3"));
    assert_eq!(rotated.expires_at_ms, None);
    assert_ne!(rotated.digest(), old.digest());
}

#[test]
fn refresh_window_and_debug_redaction() {
    let token = stored();
    let skew = super::super::super::constants_oauth::OAUTH_REFRESH_SKEW_MS;
    assert!(!token.needs_refresh(1_000_000 - skew - 1));
    assert!(token.needs_refresh(1_000_000 - skew));
    assert!(!token.is_expired(999_999));
    assert!(token.is_expired(1_000_000));
    let mut forever = stored();
    forever.expires_at_ms = None;
    assert!(!forever.needs_refresh(i64::MAX));
    let debug = format!("{token:?}");
    assert!(
        !debug.contains("at-old") && !debug.contains("rt-old"),
        "{debug}"
    );
    let json = serde_json::to_string(&token).unwrap();
    let back: StoredToken = serde_json::from_str(&json).unwrap();
    assert_eq!(back, token);
}

#[test]
fn registration_response_is_parsed() {
    assert_eq!(
        parse_registration(201, br#"{"client_id":"abc","client_id_issued_at":1}"#).unwrap(),
        ("abc".to_owned(), None)
    );
    assert_eq!(
        parse_registration(201, br#"{"client_id":"abc","client_secret":"s"}"#).unwrap(),
        ("abc".to_owned(), Some("s".to_owned()))
    );
    assert_eq!(
        parse_registration(400, br#"{"error":"invalid_redirect_uri"}"#).unwrap_err(),
        "invalid_redirect_uri"
    );
    assert!(parse_registration(201, br#"{}"#).is_err());
}
