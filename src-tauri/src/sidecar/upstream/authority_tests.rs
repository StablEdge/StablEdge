use super::*;

fn target() -> UpstreamTarget {
    UpstreamTarget {
        method: Method::POST,
        origin: NormalizedOrigin::parse("https://api.example.com/v1").unwrap(),
        path: "/v1/chat/completions".to_owned(),
    }
}

fn auth() -> UpstreamAuth {
    UpstreamAuth {
        key_ref: "keychain:a/1".to_owned(),
        auth_style: "bearer".to_owned(),
    }
}

fn fill(name: &str, value: &str) -> HeaderFill {
    HeaderFill {
        name: HeaderName::from_bytes(name.as_bytes()).unwrap(),
        value: Zeroizing::new(value.to_owned()),
        redact: vec![Zeroizing::new("sk-1".to_owned())],
    }
}

/// 固定返回一个结果的实现（每次调用现造，`HeaderFill` 不可克隆）。
struct Fixed(fn() -> Result<UpstreamGrant, UpstreamDenied>);

impl UpstreamAuthority for Fixed {
    fn authorize<'a>(
        &'a self,
        _target: &'a UpstreamTarget,
        _auth: Option<&'a UpstreamAuth>,
    ) -> BoxFuture<'a, Result<UpstreamGrant, UpstreamDenied>> {
        let result = (self.0)();
        Box::pin(async move { result })
    }
}

#[tokio::test]
async fn without_an_installed_authority_auth_is_unavailable_and_others_are_public() {
    let denied = resolve(None, &target(), Some(&auth())).await.unwrap_err();
    assert_eq!(denied, UpstreamDenied::auth_unavailable());
    let grant = resolve(None, &target(), None).await.unwrap();
    assert!(grant.fill.is_none());
    assert_eq!(grant.scope, UpstreamScope::PublicHttpsOnly);
}

#[tokio::test]
async fn a_valid_fill_and_scope_pass_through() {
    let authority = Fixed(|| {
        Ok(UpstreamGrant {
            fill: Some(fill("authorization", "Bearer sk-1")),
            scope: UpstreamScope::TrustedLocal,
        })
    });
    let grant = resolve(Some(&authority), &target(), Some(&auth()))
        .await
        .unwrap();
    assert_eq!(grant.scope, UpstreamScope::TrustedLocal);
    let fill = grant.fill.unwrap();
    assert_eq!(fill.name.as_str(), "authorization");
    assert_eq!(fill.value.as_str(), "Bearer sk-1");
    assert!(
        !format!("{fill:?}").contains("sk-1"),
        "Debug must not print secrets"
    );
}

#[tokio::test]
async fn denials_from_the_authority_keep_code_and_origin() {
    let authority = Fixed(|| {
        Err(UpstreamDenied {
            code: codes::ORIGIN_NOT_TRUSTED,
            origin: Some("https://api.example.com".to_owned()),
        })
    });
    let denied = resolve(Some(&authority), &target(), Some(&auth()))
        .await
        .unwrap_err();
    assert_eq!(denied.code, codes::ORIGIN_NOT_TRUSTED);
    assert_eq!(denied.origin.as_deref(), Some("https://api.example.com"));
}

#[tokio::test]
async fn a_fill_without_auth_is_refused() {
    let authority = Fixed(|| {
        Ok(UpstreamGrant {
            fill: Some(fill("authorization", "Bearer sk-1")),
            scope: UpstreamScope::PublicHttpsOnly,
        })
    });
    let denied = resolve(Some(&authority), &target(), None)
        .await
        .unwrap_err();
    assert_eq!(denied, UpstreamDenied::auth_unavailable());
}

#[tokio::test]
async fn protocol_headers_and_bad_values_are_refused() {
    let bad: [fn() -> Result<UpstreamGrant, UpstreamDenied>; 4] = [
        || {
            Ok(UpstreamGrant {
                fill: Some(fill("host", "a.example")),
                scope: UpstreamScope::PublicHttpsOnly,
            })
        },
        || {
            Ok(UpstreamGrant {
                fill: Some(fill("Cookie", "k=v")),
                scope: UpstreamScope::PublicHttpsOnly,
            })
        },
        || {
            Ok(UpstreamGrant {
                fill: Some(fill("x-api-key", "  ")),
                scope: UpstreamScope::PublicHttpsOnly,
            })
        },
        || {
            Ok(UpstreamGrant {
                fill: Some(fill("x-api-key", "a\r\nb")),
                scope: UpstreamScope::PublicHttpsOnly,
            })
        },
    ];
    for make in bad {
        let denied = resolve(Some(&Fixed(make)), &target(), Some(&auth()))
            .await
            .unwrap_err();
        assert_eq!(denied, UpstreamDenied::auth_unavailable());
    }
}

#[test]
fn forbidden_fill_headers_are_lowercase() {
    for name in FORBIDDEN_FILL_HEADERS {
        assert_eq!(*name, name.to_ascii_lowercase());
    }
}
