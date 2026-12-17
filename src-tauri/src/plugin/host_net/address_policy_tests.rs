use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use super::address_policy::{
    check_literal, check_resolved, classify_ip, is_local_hostname, resolve_target, AddressClass,
    CLOUD_METADATA_IPV4, CLOUD_METADATA_IPV6,
};
use super::NetTargetPolicy;
use crate::plugin::codes::{PLUGIN_HOST_NET_FAILED, PLUGIN_HOST_NET_PRIVATE_TARGET};

const TEST_TIMEOUT: Duration = Duration::from_secs(5);
const TEST_PORT: u16 = 80;

pub(super) fn public_only() -> NetTargetPolicy {
    NetTargetPolicy::default()
}

pub(super) fn allow_local() -> NetTargetPolicy {
    NetTargetPolicy::from_local_grant(true)
}

fn v4(text: &str) -> IpAddr {
    IpAddr::V4(text.parse::<Ipv4Addr>().unwrap())
}

fn v6(text: &str) -> IpAddr {
    IpAddr::V6(text.parse::<Ipv6Addr>().unwrap())
}

fn sock(ip: IpAddr) -> SocketAddr {
    SocketAddr::new(ip, TEST_PORT)
}

/// 每个段：首地址、末地址都在段内；紧邻段外的地址落到公网。
const IPV4_RANGE_EDGES: &[(&str, &str, &[&str])] = &[
    ("0.0.0.0", "0.255.255.255", &["1.0.0.0"]),
    ("10.0.0.0", "10.255.255.255", &["9.255.255.255", "11.0.0.0"]),
    (
        "100.64.0.0",
        "100.127.255.255",
        &["100.63.255.255", "100.128.0.0"],
    ),
    (
        "127.0.0.0",
        "127.255.255.255",
        &["126.255.255.255", "128.0.0.0"],
    ),
    (
        "169.254.0.0",
        "169.254.255.255",
        &["169.253.255.255", "169.255.0.0"],
    ),
    (
        "172.16.0.0",
        "172.31.255.255",
        &["172.15.255.255", "172.32.0.0"],
    ),
    (
        "192.0.0.0",
        "192.0.0.255",
        &["191.255.255.255", "192.0.1.0"],
    ),
    (
        "192.168.0.0",
        "192.168.255.255",
        &["192.167.255.255", "192.169.0.0"],
    ),
    ("224.0.0.0", "239.255.255.255", &["223.255.255.255"]),
    ("240.0.0.0", "255.255.255.254", &[]),
    ("255.255.255.255", "255.255.255.255", &[]),
];

const IPV6_RANGE_EDGES: &[(&str, &str, &[&str])] = &[
    ("::", "::", &[]),
    ("::1", "::1", &["::2"]),
    (
        "fc00::",
        "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        &["fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fe00::"],
    ),
    (
        "fe80::",
        "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        &["fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fec0::"],
    ),
    (
        "ff00::",
        "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        &["feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
    ),
];

#[test]
fn ipv4_range_edges_are_local_and_neighbours_are_public() {
    for (first, last, outside) in IPV4_RANGE_EDGES {
        assert_eq!(classify_ip(v4(first)), AddressClass::Local, "{first}");
        assert_eq!(classify_ip(v4(last)), AddressClass::Local, "{last}");
        for neighbour in *outside {
            assert_eq!(
                classify_ip(v4(neighbour)),
                AddressClass::Public,
                "{neighbour}"
            );
        }
    }
}

#[test]
fn ipv6_range_edges_are_local_and_neighbours_are_public() {
    for (first, last, outside) in IPV6_RANGE_EDGES {
        assert_eq!(classify_ip(v6(first)), AddressClass::Local, "{first}");
        assert_eq!(classify_ip(v6(last)), AddressClass::Local, "{last}");
        for neighbour in *outside {
            assert_eq!(
                classify_ip(v6(neighbour)),
                AddressClass::Public,
                "{neighbour}"
            );
        }
    }
}

#[test]
fn fake_ip_segment_is_dns_transit_with_public_neighbours() {
    for edge in ["198.18.0.0", "198.19.255.255"] {
        assert_eq!(classify_ip(v4(edge)), AddressClass::FakeIpTransit, "{edge}");
    }
    for neighbour in ["198.17.255.255", "198.20.0.0"] {
        assert_eq!(
            classify_ip(v4(neighbour)),
            AddressClass::Public,
            "{neighbour}"
        );
    }
    // URL 里直接写 Fake-IP 段：按本地地址拒绝。
    let literal = check_literal(v4("198.18.0.1"), public_only()).unwrap_err();
    assert_eq!(literal.code, PLUGIN_HOST_NET_PRIVATE_TARGET);
    // 域名解析落在 Fake-IP 段：代理中转，放行。
    assert!(check_resolved(&[sock(v4("198.18.0.1"))], public_only()).is_ok());
    assert!(check_resolved(
        &[sock(v4("198.19.255.255")), sock(v4("93.184.216.34"))],
        public_only()
    )
    .is_ok());
}

#[test]
fn embedded_ipv4_follows_the_ipv4_rules() {
    for (address, class) in [
        ("::ffff:127.0.0.1", AddressClass::Local),
        ("::ffff:10.1.2.3", AddressClass::Local),
        ("::ffff:8.8.8.8", AddressClass::Public),
        ("::ffff:169.254.169.254", AddressClass::CloudMetadata),
        ("64:ff9b::7f00:1", AddressClass::Local),
        ("64:ff9b::192.168.1.1", AddressClass::Local),
        ("64:ff9b::8.8.8.8", AddressClass::Public),
        ("64:ff9b::a9fe:a9fe", AddressClass::CloudMetadata),
        // 两个内嵌段的紧邻段外地址不再按 IPv4 解释。
        ("::fffe:7f00:1", AddressClass::Public),
        ("64:ff9b::1:7f00:1", AddressClass::Public),
    ] {
        assert_eq!(classify_ip(v6(address)), class, "{address}");
    }
}

#[test]
fn net_local_allows_private_targets_but_never_cloud_metadata() {
    for local in ["127.0.0.1", "10.0.0.8", "192.168.1.20", "100.64.0.1"] {
        assert!(check_literal(v4(local), public_only()).is_err(), "{local}");
        assert!(check_literal(v4(local), allow_local()).is_ok(), "{local}");
    }
    for local in ["::1", "fd12::1", "fe80::1"] {
        assert!(check_literal(v6(local), allow_local()).is_ok(), "{local}");
    }
    for metadata in [
        IpAddr::V4(CLOUD_METADATA_IPV4),
        IpAddr::V6(CLOUD_METADATA_IPV6),
    ] {
        for policy in [public_only(), allow_local()] {
            let error = check_literal(metadata, policy).unwrap_err();
            assert_eq!(error.code, PLUGIN_HOST_NET_PRIVATE_TARGET);
            assert!(check_resolved(&[sock(metadata)], policy).is_err());
        }
    }
    // 元数据旁边的链路本地地址只是普通本地地址。
    assert!(check_literal(v4("169.254.169.253"), allow_local()).is_ok());
}

#[test]
fn resolved_set_with_any_private_address_is_rejected() {
    let mixed = [sock(v4("93.184.216.34")), sock(v4("10.0.0.1"))];
    let error = check_resolved(&mixed, public_only()).unwrap_err();
    assert_eq!(error.code, PLUGIN_HOST_NET_PRIVATE_TARGET);
    assert!(check_resolved(&mixed, allow_local()).is_ok());

    let ipv6_mixed = [sock(v6("2606:4700::1111")), sock(v6("::1"))];
    assert!(check_resolved(&ipv6_mixed, public_only()).is_err());

    let with_metadata = [sock(v4("10.0.0.1")), sock(IpAddr::V4(CLOUD_METADATA_IPV4))];
    assert!(check_resolved(&with_metadata, allow_local()).is_err());

    let public = [sock(v4("93.184.216.34")), sock(v6("2606:4700::1111"))];
    assert!(check_resolved(&public, public_only()).is_ok());
}

#[test]
fn local_hostnames_are_recognised() {
    for host in [
        "localhost",
        "LOCALHOST",
        "localhost.",
        "app.localhost",
        "printer.local",
        "NAS.Local.",
    ] {
        assert!(is_local_hostname(host), "{host}");
    }
    for host in [
        "localhost.example.com",
        "example.com",
        "local",
        "mylocal",
        "notlocalhost",
    ] {
        assert!(!is_local_hostname(host), "{host}");
    }
}

#[tokio::test]
async fn literal_spellings_are_normalised_before_the_check() {
    for raw in [
        "http://127.0.0.1/",
        "http://127.1/",
        "http://0x7f.1/",
        "http://0x7f000001/",
        "http://2130706433/",
        "http://0177.0.0.1/",
        "http://017700000001/",
        "http://0/",
        "http://[::1]/",
        "http://[0:0:0:0:0:0:0:1]/",
        "http://[::ffff:7f00:1]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[64:ff9b::127.0.0.1]/",
        "http://localhost/",
        "http://LocalHost.:8080/",
        "http://api.localhost/",
        "http://printer.local/",
        "http://198.18.0.1/",
    ] {
        let url = url::Url::parse(raw).unwrap();
        let error = resolve_target(&url, public_only(), TEST_TIMEOUT)
            .await
            .unwrap_err();
        assert_eq!(error.code, PLUGIN_HOST_NET_PRIVATE_TARGET, "{raw}");
    }
    for raw in [
        "http://169.254.169.254/latest/meta-data/",
        "http://0xa9fea9fe/",
        "http://[::ffff:a9fe:a9fe]/",
        "http://[fd00:ec2::254]/",
    ] {
        let url = url::Url::parse(raw).unwrap();
        assert!(
            resolve_target(&url, allow_local(), TEST_TIMEOUT)
                .await
                .is_err(),
            "{raw}"
        );
    }
    let public = url::Url::parse("https://8.8.8.8/").unwrap();
    assert_eq!(
        resolve_target(&public, public_only(), TEST_TIMEOUT)
            .await
            .unwrap(),
        None
    );
}

/// mDNS `.local` 主机名与 localhost 同规则：未授权时不解析直接拒绝；授权后照常走 DNS，
/// 结果只可能是放行或可重试的解析失败，不再因主机名被拒。
#[tokio::test]
async fn mdns_local_hostnames_follow_the_localhost_rule() {
    const MDNS_TIMEOUT: Duration = Duration::from_millis(500);
    for raw in [
        "http://printer.local/",
        "https://NAS.Local.:8443/",
        "http://stabledge-test-host.local/",
    ] {
        let url = url::Url::parse(raw).unwrap();
        let denied = resolve_target(&url, public_only(), MDNS_TIMEOUT)
            .await
            .unwrap_err();
        assert_eq!(denied.code, PLUGIN_HOST_NET_PRIVATE_TARGET, "{raw}");
        match resolve_target(&url, allow_local(), MDNS_TIMEOUT).await {
            Ok(_) => {}
            Err(error) => assert_eq!(error.code, PLUGIN_HOST_NET_FAILED, "{raw}"),
        }
    }
}

/// 授权后域名照常解析，且返回的地址就是要固定进 HTTP 客户端的那一组（防 rebinding）。
#[tokio::test]
async fn granted_hostname_is_resolved_once_and_pinned() {
    let url = url::Url::parse("http://localhost:17641/").unwrap();
    let (domain, addrs) = resolve_target(&url, allow_local(), TEST_TIMEOUT)
        .await
        .unwrap()
        .expect("domain targets return pinned addresses");
    assert_eq!(domain, "localhost");
    assert!(!addrs.is_empty());
    assert!(addrs
        .iter()
        .all(|addr| addr.ip().is_loopback() && addr.port() == 17641));
}
