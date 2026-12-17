//! 出口地址判定与钉住（对齐稿 v0.1 §3.4「安全」）：URL 里是 IP 字面量就直接按范围判；是域名就先解析，
//! 每个地址都按范围判，有一个不过就整体拒绝，过了把这组地址交给 HTTP 客户端钉住
//! （`resolve_to_addrs`），连接时不再查 DNS，防 DNS rebinding。
//!
//! 解析器沿用插件出站的 [`HostLookup`]，单测换成假的。

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use serde_json::json;
use url::Host;

use super::origin::NormalizedOrigin;
use super::scope::{check_ip, UpstreamScope};
use crate::ipc::sidecar_pipe::fields;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::plugin::host_net::address_policy::HostLookup;
use crate::sidecar::pipe::wire::PipeErr;

/// 拒绝类错误，`detail.origin` 给确认卡片用。
pub(crate) fn denied(code: &str, origin: &str) -> PipeErr {
    PipeErr {
        detail: Some(json!({ fields::ORIGIN: origin })),
        ..PipeErr::new(code, format!("upstream {origin} is not allowed"))
    }
}

/// 判定目标地址。返回 `Some((域名, 地址))` 时必须钉进客户端；IP 字面量返回 `None`。
pub(crate) async fn resolve(
    url: &url::Url,
    origin: &NormalizedOrigin,
    scope: UpstreamScope,
    timeout: Duration,
    lookup: &HostLookup,
) -> Result<Option<(String, Vec<SocketAddr>)>, PipeErr> {
    let check = |ip: IpAddr, resolved: bool| {
        check_ip(scope, ip, resolved).map_err(|code| denied(code, origin.as_str()))
    };
    let domain = match url.host() {
        Some(Host::Ipv4(ip)) => return check(IpAddr::V4(ip), false).map(|()| None),
        Some(Host::Ipv6(ip)) => return check(IpAddr::V6(ip), false).map(|()| None),
        Some(Host::Domain(domain)) => domain.to_owned(),
        None => return Err(PipeErr::new(codes::UPSTREAM_URL_INVALID, "URL has no host")),
    };
    let port = url
        .port_or_known_default()
        .ok_or_else(|| PipeErr::new(codes::UPSTREAM_URL_INVALID, "URL has no port"))?;
    let unresolved = |why: &str| {
        PipeErr::new(
            codes::UPSTREAM_CONNECT_FAILED,
            format!("resolve {origin}: {why}"),
        )
    };
    let addrs = tokio::time::timeout(timeout, lookup(domain.clone(), port))
        .await
        .map_err(|_| unresolved("timed out"))?
        .map_err(|e| unresolved(&e.to_string()))?;
    if addrs.is_empty() {
        return Err(unresolved("no addresses"));
    }
    for addr in &addrs {
        check(addr.ip(), true)?;
    }
    Ok(Some((domain, addrs)))
}
