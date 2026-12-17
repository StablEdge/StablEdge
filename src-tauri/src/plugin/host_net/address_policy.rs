//! `host.net.fetch` 目标地址策略（SSRF / DNS rebinding 防护）。
//!
//! 默认只放行公网：私网、回环、链路本地、CGNAT、组播、保留段与本机主机名一律拒绝。
//! 插件获得敏感权限 `net.local` 后放行局域网与本机；云元数据地址无论如何都拒绝。
//!
//! 为什么不直接复用 `security::outbound_url::is_public_ip`：它漏了 `192.0.0.0/24`
//! 与 NAT64 `64:ff9b::/96`，又额外拒绝文档段；而这里需要区分「可授权的本地」与
//! 「永不放行的元数据」两档，布尔判定表达不了。Clash / Surge Fake-IP 段的判定
//! 直接复用 [`is_dns_fake_ip_transit`]：域名解析落在该段视为代理中转放行，
//! 但 URL 里直接写该段 IP 字面量按本地地址处理。
//!
//! DNS rebinding：域名只在这里解析一次，判定通过后由调用方把同一组地址固定进
//! reqwest（`resolve_to_addrs`），连接阶段不会再查 DNS 拿到另一组地址。
//!
//! 同一套判定也用于插件事件长连接（`plugin_events`，`events.connect`）：它通过
//! [`resolve_target_with`] 注入解析器，测试可以模拟每次重连解析到不同地址。

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use url::Host;

use crate::commands::error::SerializableError;
use crate::plugin::codes::{PLUGIN_HOST_NET_FAILED, PLUGIN_HOST_NET_PRIVATE_TARGET};
use crate::security::outbound_url::is_dns_fake_ip_transit;

/// 调用方按 `net.local` 授权结果构造的地址策略。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NetTargetPolicy {
    allow_local: bool,
}

impl NetTargetPolicy {
    pub fn from_local_grant(granted: bool) -> Self {
        Self {
            allow_local: granted,
        }
    }

    pub fn allows_local(self) -> bool {
        self.allow_local
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Ipv4Range {
    network: Ipv4Addr,
    prefix_len: u32,
}

impl Ipv4Range {
    const fn new(network: Ipv4Addr, prefix_len: u32) -> Self {
        Self {
            network,
            prefix_len,
        }
    }

    pub(super) fn contains(self, ip: Ipv4Addr) -> bool {
        let mask = u32::MAX
            .checked_shl(IPV4_BITS - self.prefix_len)
            .unwrap_or(0);
        u32::from(ip) & mask == u32::from(self.network) & mask
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Ipv6Range {
    network: Ipv6Addr,
    prefix_len: u32,
}

impl Ipv6Range {
    const fn new(network: Ipv6Addr, prefix_len: u32) -> Self {
        Self {
            network,
            prefix_len,
        }
    }

    pub(super) fn contains(self, ip: Ipv6Addr) -> bool {
        let mask = u128::MAX
            .checked_shl(IPV6_BITS - self.prefix_len)
            .unwrap_or(0);
        u128::from(ip) & mask == u128::from(self.network) & mask
    }
}

const IPV4_BITS: u32 = 32;
const IPV6_BITS: u32 = 128;
/// 内嵌 IPv4 的 IPv6 段：后 32 位就是 IPv4 地址。
const EMBEDDED_IPV4_MASK: u128 = u32::MAX as u128;

pub(super) const IPV4_THIS_NETWORK: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(0, 0, 0, 0), 8);
pub(super) const IPV4_PRIVATE_10: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(10, 0, 0, 0), 8);
pub(super) const IPV4_CGNAT: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(100, 64, 0, 0), 10);
pub(super) const IPV4_LOOPBACK: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(127, 0, 0, 0), 8);
pub(super) const IPV4_LINK_LOCAL: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(169, 254, 0, 0), 16);
pub(super) const IPV4_PRIVATE_172: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(172, 16, 0, 0), 12);
pub(super) const IPV4_IETF_PROTOCOL: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(192, 0, 0, 0), 24);
pub(super) const IPV4_PRIVATE_192: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(192, 168, 0, 0), 16);
pub(super) const IPV4_MULTICAST: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(224, 0, 0, 0), 4);
pub(super) const IPV4_RESERVED: Ipv4Range = Ipv4Range::new(Ipv4Addr::new(240, 0, 0, 0), 4);
pub(super) const IPV4_LIMITED_BROADCAST: Ipv4Range =
    Ipv4Range::new(Ipv4Addr::new(255, 255, 255, 255), 32);

/// 默认拒绝、`net.local` 授权后放行的 IPv4 段。
const LOCAL_IPV4_RANGES: [Ipv4Range; 11] = [
    IPV4_THIS_NETWORK,
    IPV4_PRIVATE_10,
    IPV4_CGNAT,
    IPV4_LOOPBACK,
    IPV4_LINK_LOCAL,
    IPV4_PRIVATE_172,
    IPV4_IETF_PROTOCOL,
    IPV4_PRIVATE_192,
    IPV4_MULTICAST,
    IPV4_RESERVED,
    IPV4_LIMITED_BROADCAST,
];

pub(super) const IPV6_UNSPECIFIED: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0, 0, 0, 0, 0, 0, 0, 0), 128);
pub(super) const IPV6_LOOPBACK: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0, 0, 0, 0, 0, 0, 0, 1), 128);
pub(super) const IPV6_UNIQUE_LOCAL: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7);
pub(super) const IPV6_LINK_LOCAL: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10);
pub(super) const IPV6_MULTICAST: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0xff00, 0, 0, 0, 0, 0, 0, 0), 8);

/// 默认拒绝、`net.local` 授权后放行的 IPv6 段。
const LOCAL_IPV6_RANGES: [Ipv6Range; 5] = [
    IPV6_UNSPECIFIED,
    IPV6_LOOPBACK,
    IPV6_UNIQUE_LOCAL,
    IPV6_LINK_LOCAL,
    IPV6_MULTICAST,
];

pub(super) const IPV6_IPV4_MAPPED: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0, 0, 0, 0, 0, 0xffff, 0, 0), 96);
pub(super) const IPV6_NAT64: Ipv6Range =
    Ipv6Range::new(Ipv6Addr::new(0x64, 0xff9b, 0, 0, 0, 0, 0, 0), 96);

/// 后 32 位内嵌 IPv4 的段：按内嵌的 IPv4 判定，防止用 IPv6 写法绕过 IPv4 规则。
const EMBEDDED_IPV4_RANGES: [Ipv6Range; 2] = [IPV6_IPV4_MAPPED, IPV6_NAT64];

/// AWS / GCP / Azure / OpenStack 通用的云元数据地址（IPv4）。
pub(super) const CLOUD_METADATA_IPV4: Ipv4Addr = Ipv4Addr::new(169, 254, 169, 254);
/// AWS Nitro 实例元数据的 IPv6 地址。
pub(super) const CLOUD_METADATA_IPV6: Ipv6Addr = Ipv6Addr::new(0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254);

const LOCALHOST_NAME: &str = "localhost";
const LOCALHOST_SUFFIX: &str = ".localhost";
const MDNS_LOCAL_SUFFIX: &str = ".local";
const FQDN_ROOT: char = '.';

const MESSAGE_LOCAL_TARGET: &str =
    "Target resolves to a private, loopback or link-local address; the net.local permission is required";
const MESSAGE_METADATA_TARGET: &str = "Cloud metadata addresses are always blocked";
const MESSAGE_LOCAL_HOSTNAME: &str =
    "Local hostnames such as localhost or *.local require the net.local permission";
const MESSAGE_DNS_FAILED: &str = "DNS resolution failed";
const MESSAGE_DNS_TIMEOUT: &str = "DNS resolution timed out";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AddressClass {
    Public,
    FakeIpTransit,
    Local,
    CloudMetadata,
}

pub(super) fn classify_ip(ip: IpAddr) -> AddressClass {
    match ip {
        IpAddr::V4(v4) => classify_ipv4(v4),
        IpAddr::V6(v6) => classify_ipv6(v6),
    }
}

fn classify_ipv4(ip: Ipv4Addr) -> AddressClass {
    if ip == CLOUD_METADATA_IPV4 {
        AddressClass::CloudMetadata
    } else if is_dns_fake_ip_transit(IpAddr::V4(ip)) {
        AddressClass::FakeIpTransit
    } else if LOCAL_IPV4_RANGES.iter().any(|range| range.contains(ip)) {
        AddressClass::Local
    } else {
        AddressClass::Public
    }
}

fn classify_ipv6(ip: Ipv6Addr) -> AddressClass {
    if ip == CLOUD_METADATA_IPV6 {
        return AddressClass::CloudMetadata;
    }
    if EMBEDDED_IPV4_RANGES.iter().any(|range| range.contains(ip)) {
        let embedded = (u128::from(ip) & EMBEDDED_IPV4_MASK) as u32;
        return classify_ipv4(Ipv4Addr::from(embedded));
    }
    if LOCAL_IPV6_RANGES.iter().any(|range| range.contains(ip)) {
        AddressClass::Local
    } else {
        AddressClass::Public
    }
}

pub(super) fn is_local_hostname(host: &str) -> bool {
    let host = host.trim_end_matches(FQDN_ROOT).to_ascii_lowercase();
    host == LOCALHOST_NAME || host.ends_with(LOCALHOST_SUFFIX) || host.ends_with(MDNS_LOCAL_SUFFIX)
}

/// URL 中直接写出的 IP：Fake-IP 段不是 DNS 中转结果，按本地地址处理。
pub(super) fn check_literal(ip: IpAddr, policy: NetTargetPolicy) -> Result<(), SerializableError> {
    match classify_ip(ip) {
        AddressClass::Public => Ok(()),
        AddressClass::CloudMetadata => Err(denied(MESSAGE_METADATA_TARGET)),
        AddressClass::Local | AddressClass::FakeIpTransit => local_decision(policy),
    }
}

/// DNS 解析结果：只要有一个地址不被允许，整次请求拒绝（防止多 A 记录混入私网）。
pub(super) fn check_resolved(
    addrs: &[SocketAddr],
    policy: NetTargetPolicy,
) -> Result<(), SerializableError> {
    let classes: Vec<AddressClass> = addrs.iter().map(|addr| classify_ip(addr.ip())).collect();
    if classes.contains(&AddressClass::CloudMetadata) {
        return Err(denied(MESSAGE_METADATA_TARGET));
    }
    if classes.contains(&AddressClass::Local) {
        return local_decision(policy);
    }
    Ok(())
}

fn local_decision(policy: NetTargetPolicy) -> Result<(), SerializableError> {
    if policy.allows_local() {
        Ok(())
    } else {
        Err(denied(MESSAGE_LOCAL_TARGET))
    }
}

pub(crate) type LookupResult = std::io::Result<Vec<SocketAddr>>;

/// 域名解析器：输入（域名, 端口），返回解析出的全部地址。
pub(crate) type HostLookup =
    Arc<dyn Fn(String, u16) -> BoxFuture<'static, LookupResult> + Send + Sync>;

/// 系统 DNS 解析（`tokio::net::lookup_host`）。
pub(crate) fn system_lookup() -> HostLookup {
    Arc::new(
        |domain: String, port: u16| -> BoxFuture<'static, LookupResult> {
            Box::pin(async move {
                tokio::net::lookup_host((domain.as_str(), port))
                    .await
                    .map(|addrs| addrs.collect::<Vec<SocketAddr>>())
            })
        },
    )
}

/// 判定 URL 目标。返回 `Some((域名, 地址))` 时调用方必须把这组地址固定进 HTTP 客户端；
/// IP 字面量无需解析，返回 `None`。
pub(super) async fn resolve_target(
    url: &url::Url,
    policy: NetTargetPolicy,
    timeout: Duration,
) -> Result<Option<(String, Vec<SocketAddr>)>, SerializableError> {
    resolve_target_with(url, policy, timeout, &system_lookup()).await
}

/// 同 [`resolve_target`]，域名解析交给调用方提供的 `lookup`。
pub(crate) async fn resolve_target_with(
    url: &url::Url,
    policy: NetTargetPolicy,
    timeout: Duration,
    lookup: &HostLookup,
) -> Result<Option<(String, Vec<SocketAddr>)>, SerializableError> {
    let domain = match url.host() {
        Some(Host::Ipv4(ip)) => return check_literal(IpAddr::V4(ip), policy).map(|()| None),
        Some(Host::Ipv6(ip)) => return check_literal(IpAddr::V6(ip), policy).map(|()| None),
        Some(Host::Domain(domain)) => domain,
        None => return Err(super::invalid_request("URL has no host")),
    };
    if !policy.allows_local() && is_local_hostname(domain) {
        return Err(denied(MESSAGE_LOCAL_HOSTNAME));
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| super::invalid_request("URL has no port"))?;
    let addrs: Vec<SocketAddr> = tokio::time::timeout(timeout, lookup(domain.to_owned(), port))
        .await
        .map_err(|_| SerializableError::retryable(PLUGIN_HOST_NET_FAILED, MESSAGE_DNS_TIMEOUT))?
        .map_err(|_| SerializableError::retryable(PLUGIN_HOST_NET_FAILED, MESSAGE_DNS_FAILED))?;
    if addrs.is_empty() {
        return Err(SerializableError::retryable(
            PLUGIN_HOST_NET_FAILED,
            MESSAGE_DNS_FAILED,
        ));
    }
    check_resolved(&addrs, policy)?;
    Ok(Some((domain.to_owned(), addrs)))
}

fn denied(message: &str) -> SerializableError {
    SerializableError::new(PLUGIN_HOST_NET_PRIVATE_TARGET, message)
}
