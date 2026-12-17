use super::UpstreamScope::{PublicHttpsOnly, TrustedLocal};
use super::*;

fn ip(raw: &str) -> IpAddr {
    raw.parse().unwrap()
}

fn url(raw: &str) -> url::Url {
    url::Url::parse(raw).unwrap()
}

#[test]
fn public_scope_only_allows_https() {
    assert_eq!(
        check_scheme(PublicHttpsOnly, &url("https://a.example")),
        Ok(())
    );
    assert_eq!(
        check_scheme(PublicHttpsOnly, &url("http://a.example")),
        Err(codes::UPSTREAM_SCHEME_NOT_ALLOWED)
    );
    assert_eq!(
        check_scheme(TrustedLocal, &url("http://127.0.0.1:11434")),
        Ok(())
    );
    assert_eq!(check_scheme(TrustedLocal, &url("https://10.0.0.2")), Ok(()));
    for scope in [PublicHttpsOnly, TrustedLocal] {
        assert_eq!(
            check_scheme(scope, &url("ws://a.example")),
            Err(codes::UPSTREAM_URL_INVALID)
        );
    }
}

#[test]
fn public_scope_rejects_local_addresses() {
    assert_eq!(check_ip(PublicHttpsOnly, ip("8.8.8.8"), false), Ok(()));
    assert_eq!(
        check_ip(PublicHttpsOnly, ip("2606:4700::1111"), true),
        Ok(())
    );
    for local in [
        "127.0.0.1",
        "10.1.2.3",
        "192.168.1.9",
        "100.64.0.1",
        "::1",
        "fd00::1",
    ] {
        assert_eq!(
            check_ip(PublicHttpsOnly, ip(local), true),
            Err(codes::UPSTREAM_PRIVATE_ADDRESS),
            "{local}"
        );
    }
}

#[test]
fn fake_ip_transit_is_only_public_when_resolved() {
    assert_eq!(check_ip(PublicHttpsOnly, ip("198.18.0.7"), true), Ok(()));
    assert_eq!(
        check_ip(PublicHttpsOnly, ip("198.18.0.7"), false),
        Err(codes::UPSTREAM_BLOCKED_ADDRESS)
    );
    assert_eq!(
        check_ip(TrustedLocal, ip("198.18.0.7"), true),
        Err(codes::UPSTREAM_PUBLIC_ADDRESS)
    );
}

#[test]
fn local_scope_rejects_public_addresses() {
    for local in [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.9",
        "::1",
        "fd00::1",
    ] {
        assert_eq!(check_ip(TrustedLocal, ip(local), true), Ok(()), "{local}");
    }
    for public in ["8.8.8.8", "2606:4700::1111"] {
        assert_eq!(
            check_ip(TrustedLocal, ip(public), true),
            Err(codes::UPSTREAM_PUBLIC_ADDRESS),
            "{public}"
        );
    }
}

#[test]
fn link_local_and_metadata_are_always_blocked() {
    for blocked in [
        "169.254.169.254",
        "169.254.1.1",
        "fe80::1",
        "0.0.0.0",
        "224.0.0.1",
    ] {
        for scope in [PublicHttpsOnly, TrustedLocal] {
            assert_eq!(
                check_ip(scope, ip(blocked), true),
                Err(codes::UPSTREAM_BLOCKED_ADDRESS),
                "{blocked} {scope:?}"
            );
        }
    }
}
