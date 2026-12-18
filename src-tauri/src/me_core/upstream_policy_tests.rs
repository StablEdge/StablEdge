use std::collections::{BTreeMap, BTreeSet};

use super::super::me_data::{LocalProbe, MeData};
use super::*;
use crate::ipc::sidecar_pipe_codes::UPSTREAM_AUTH_UNAVAILABLE;

const KEY: &str = "keychain:openai/1";
const PUBLIC: &str = "https://api.example.com";
const PROBE: &str = "http://127.0.0.1:11434";
const LAN: &str = "http://192.168.1.20:8000";

fn data() -> MeData {
    MeData {
        auth_styles: BTreeMap::from([
            (
                "bearer".to_owned(),
                AuthStyle::Header {
                    name: HeaderName::from_static("authorization"),
                    prefix: "Bearer ".to_owned(),
                },
            ),
            ("none".to_owned(), AuthStyle::None),
            ("signed".to_owned(), AuthStyle::SelfSigned),
        ]),
        default_origins: BTreeSet::new(),
        local_probes: vec![LocalProbe {
            origin: PROBE.to_owned(),
            path: "/api/version".to_owned(),
        }],
    }
}

fn tables(key_origins: &[&str], local: &[&str]) -> Store {
    let mut store = Store::default();
    let set = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<BTreeSet<_>>();
    store.keys.insert(KEY.to_owned(), set(key_origins));
    store.local = set(local);
    store
}

fn auth(style: &str) -> Option<AuthRef<'_>> {
    Some(AuthRef {
        key_ref: KEY,
        auth_style: style,
    })
}

#[test]
fn without_key_only_listed_local_origins_get_trusted_local() {
    let data = data();
    let t = tables(&[], &[LAN, PUBLIC]);
    let open = |method, origin, path| decide(method, origin, path, None, &t, Some(&data));
    // 随包本机默认地址：GET、POST 不论路径都放行（探测、发现模型、取详情、对话）。
    for (method, path) in [
        ("GET", "/api/version"),
        ("GET", "/api/tags"),
        ("GET", "/v1/models/capabilities"),
        ("POST", "/api/show"),
        ("POST", "/v1/chat/completions"),
    ] {
        assert_eq!(
            open(method, PROBE, path),
            Ok(Decision::Open(Scope::TrustedLocal)),
            "{method} {path}"
        );
    }
    // 其它方法不放宽，按本机服务表判断（不在表里）。
    for method in ["PUT", "DELETE", "PATCH"] {
        assert_eq!(
            open(method, PROBE, "/api/delete"),
            Ok(Decision::Open(Scope::PublicHttpsOnly)),
            "{method}"
        );
    }
    // 同主机换个端口不算默认地址。
    assert_eq!(
        open("GET", "http://127.0.0.1:11435", "/api/version"),
        Ok(Decision::Open(Scope::PublicHttpsOnly))
    );
    assert_eq!(
        open("POST", LAN, "/v1/chat"),
        Ok(Decision::Open(Scope::TrustedLocal))
    );
    // 表里的公网 https 不因为在表里就放宽。
    assert_eq!(
        open("GET", PUBLIC, "/"),
        Ok(Decision::Open(Scope::PublicHttpsOnly))
    );
    // me-data 不可用时探测不算数。
    assert_eq!(
        decide("GET", PROBE, "/api/version", None, &t, None),
        Ok(Decision::Open(Scope::PublicHttpsOnly))
    );
}

#[test]
fn with_key_trust_is_checked_before_anything_else() {
    let t = tables(&[PUBLIC, LAN], &[]);
    let data = data();
    // 不在这把 Key 的信任表里：直接拒、带 origin，me-data 坏了也一样先报这个。
    for d in [Some(&data), None] {
        assert_eq!(
            decide("POST", "https://evil.example", "/", auth("bearer"), &t, d),
            Err(Denial {
                code: ORIGIN_NOT_TRUSTED,
                origin: Some("https://evil.example".to_owned()),
            })
        );
    }
    let other_key = AuthRef {
        key_ref: "keychain:other/1",
        auth_style: "bearer",
    };
    assert_eq!(
        decide("POST", PUBLIC, "/", Some(other_key), &t, Some(&data))
            .unwrap_err()
            .code,
        ORIGIN_NOT_TRUSTED
    );
}

#[test]
fn with_key_style_decides_the_fill() {
    let t = tables(&[PUBLIC, LAN], &[]);
    let data = data();
    let fill = |origin, style| decide("POST", origin, "/v1", auth(style), &t, Some(&data));
    assert_eq!(
        fill(PUBLIC, "bearer"),
        Ok(Decision::Fill {
            key_ref: KEY.to_owned(),
            header: HeaderName::from_static("authorization"),
            prefix: "Bearer ".to_owned(),
            scope: Scope::PublicHttpsOnly,
        })
    );
    assert!(matches!(
        fill(LAN, "bearer"),
        Ok(Decision::Fill {
            scope: Scope::TrustedLocal,
            ..
        })
    ));
    assert_eq!(fill(LAN, "none"), Ok(Decision::Open(Scope::TrustedLocal)));
    assert_eq!(
        fill(PUBLIC, "signed").unwrap_err().code,
        UPSTREAM_AUTH_SELF_SIGNED
    );
    assert_eq!(
        fill(PUBLIC, "unknown").unwrap_err().code,
        UPSTREAM_AUTH_UNAVAILABLE
    );
    assert_eq!(
        decide("POST", PUBLIC, "/", auth("bearer"), &t, None)
            .unwrap_err()
            .code,
        UPSTREAM_AUTH_UNAVAILABLE
    );
}

#[test]
fn local_origins_are_http_loopback_or_private() {
    for origin in [
        "http://api.example.com",
        "https://localhost:8443",
        "https://127.0.0.1",
        "https://10.0.0.5",
        "https://172.16.0.1",
        "https://100.64.0.1",
        "https://[::1]",
        "https://[fd00::1]",
    ] {
        assert_eq!(listed_scope(origin), Scope::TrustedLocal, "{origin}");
    }
    for origin in [
        "https://api.example.com",
        "https://8.8.8.8",
        "https://[2001:db8::1]",
        // 链路本地不放宽：通用层任何范围都拒（UPSTREAM_BLOCKED_ADDRESS）。
        "https://169.254.1.1",
        "https://[fe80::1]",
        "nope",
    ] {
        assert_eq!(listed_scope(origin), Scope::PublicHttpsOnly, "{origin}");
    }
}

#[test]
fn header_value_rejects_empty_or_broken_keys_and_lists_what_to_redact() {
    let (value, redact) = header_value("Bearer ", " sk-123 ").unwrap();
    assert_eq!(value.as_str(), "Bearer sk-123");
    let redact: Vec<&str> = redact.iter().map(|s| s.as_str()).collect();
    assert_eq!(redact, ["sk-123", "Bearer sk-123"]);
    for key in ["", "   ", "a\nb", "a\rb"] {
        assert_eq!(
            header_value("", key).unwrap_err().code,
            UPSTREAM_AUTH_UNAVAILABLE
        );
    }
}
