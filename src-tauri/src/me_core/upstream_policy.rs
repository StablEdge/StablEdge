//! 出口代填的放行判断（桌面 `sidecar::upstream::authority` 的 Me 实现用；对齐稿 v0.1 §3.4、§9.3）。
//!
//! 这里只做纯判断，不碰钥匙串、不发请求：输入是通用层规范化过的 origin、方法、路径、可选的
//! `{key_ref, auth_style}`，加上宿主的两张地址表和 MH 的随包数据；输出是「不带 Key 放行」
//! 「取这把 Key、按这个头填」或拒绝码。取 Key（`spawn_blocking`）和组装 `UpstreamGrant`
//! 在适配层做，**先判信任再取 Key**：判断不过时明文根本不会被取出来。
//!
//! 放行范围：通用层默认只许公网 https。只有本机、私网或 http 的地址，并且命中了宿主的表
//! （Key 的信任表、本机服务表，或 GET / POST 发往随包本机预设默认地址）才返回 [`Scope::TrustedLocal`]。
//! 信任表里的 https 域名一律 [`Scope::PublicHttpsOnly`]：局域网里解析到私网的会被通用层拒绝
//! （`UPSTREAM_PRIVATE_ADDRESS`），第一阶段已知限制。
//! 两个范围在通用层（`sidecar::upstream::scope`）按解析后钉住的 IP 互斥把关：TrustedLocal 只许回环和私网，
//! 落到公网回 `UPSTREAM_PUBLIC_ADDRESS`；链路本地、云元数据等任何范围都拒（`UPSTREAM_BLOCKED_ADDRESS`）。
//! 所以写成域名的 http 地址给 TrustedLocal 也不会明文访问公网。

use std::net::IpAddr;

use reqwest::header::HeaderName;
use zeroize::Zeroizing;

use super::me_data::{AuthStyle, MeData};
use super::origins::Store;
use crate::ipc::sidecar_pipe_codes::{ORIGIN_NOT_TRUSTED, UPSTREAM_AUTH_SELF_SIGNED};
pub(crate) use crate::sidecar::upstream::authority::UpstreamDenied as Denial;
pub(crate) use crate::sidecar::upstream::authority::UpstreamScope as Scope;

/// 判断结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Decision {
    /// 不带 Key 出站。
    Open(Scope),
    /// 从钥匙串取 `key_ref` 的明文，写成 `header: prefix + key`。
    Fill {
        key_ref: String,
        header: HeaderName,
        prefix: String,
        scope: Scope,
    },
}

/// 这次请求带的鉴权引用（sidecar 给的，宿主不信任其内容，只拿来查表）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct AuthRef<'a> {
    pub key_ref: &'a str,
    pub auth_style: &'a str,
}

/// 规范化 origin 的 host 是不是本机、私网，或者 scheme 是 http。只有这类地址才可能放宽到 TrustedLocal。
fn is_local_origin(origin: &str) -> bool {
    let Ok(url) = url::Url::parse(origin) else {
        return false;
    };
    if url.scheme() == "http" {
        return true;
    }
    match url.host() {
        Some(url::Host::Domain(domain)) => domain == "localhost",
        Some(url::Host::Ipv4(ip)) => is_local_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => is_local_ip(IpAddr::V6(ip)),
        None => false,
    }
}

/// 回环和私网（与通用层 TrustedLocal 放行的一致）。链路本地不算：通用层任何范围都拒。
fn is_local_ip(ip: IpAddr) -> bool {
    crate::security::outbound_mcp::is_loopback_ip(ip)
        || crate::security::outbound_mcp::is_private_ip(ip)
}

/// 命中了宿主的表之后给的范围。
fn listed_scope(origin: &str) -> Scope {
    if is_local_origin(origin) {
        Scope::TrustedLocal
    } else {
        Scope::PublicHttpsOnly
    }
}

/// 随包本机默认地址只放行这两种方法（探测、发现模型、取详情、对话都在内）。
const LOCAL_DEFAULT_METHODS: [&str; 2] = ["GET", "POST"];

/// 放行判断。`origin` 必须是通用层规范化过的；`data` 为 `None` 表示 me-data 不可用。
pub(crate) fn decide(
    method: &str,
    origin: &str,
    path: &str,
    auth: Option<AuthRef<'_>>,
    tables: &Store,
    data: Option<&MeData>,
) -> Result<Decision, Denial> {
    let decision = decide_inner(method, origin, auth, tables, data);
    // 只记地址和路径（不带 query、不带 Key），被拒或落到公网范围时排查用。
    tracing::debug!(
        method,
        origin,
        path,
        keyed = auth.is_some(),
        ?decision,
        "[me-core] upstream decision"
    );
    decision
}

fn decide_inner(
    method: &str,
    origin: &str,
    auth: Option<AuthRef<'_>>,
    tables: &Store,
    data: Option<&MeData>,
) -> Result<Decision, Denial> {
    let Some(auth) = auth else {
        let local_default = LOCAL_DEFAULT_METHODS.contains(&method)
            && data.is_some_and(|data| data.is_local_default(origin));
        let listed = local_default || tables.local.contains(origin);
        return Ok(Decision::Open(if listed {
            listed_scope(origin)
        } else {
            Scope::PublicHttpsOnly
        }));
    };
    // 先判信任：不过就拒，不取 Key。
    let trusted = tables
        .keys
        .get(auth.key_ref)
        .is_some_and(|origins| origins.contains(origin));
    if !trusted {
        return Err(Denial {
            code: ORIGIN_NOT_TRUSTED,
            origin: Some(origin.to_owned()),
        });
    }
    match data.and_then(|data| data.auth_style(auth.auth_style)) {
        Some(AuthStyle::Header { name, prefix }) => Ok(Decision::Fill {
            key_ref: auth.key_ref.to_owned(),
            header: name.clone(),
            prefix: prefix.clone(),
            scope: listed_scope(origin),
        }),
        // 不带 Key 的鉴权方式却给了 key_ref：按不带 Key 放行（Key 不取）。
        Some(AuthStyle::None) => Ok(Decision::Open(listed_scope(origin))),
        Some(AuthStyle::SelfSigned) => Err(Denial {
            code: UPSTREAM_AUTH_SELF_SIGNED,
            origin: None,
        }),
        None => Err(Denial::auth_unavailable()),
    }
}

/// 头值和打码表都是明文，析构时清零。
pub(crate) type Secret = Zeroizing<String>;

/// 取到明文后组装要写的头值和打码表（明文本身、整段头值）。空 Key 或带换行当作取不到。
pub(crate) fn header_value(prefix: &str, key: &str) -> Result<(Secret, Vec<Secret>), Denial> {
    let key = key.trim();
    if key.is_empty() || key.contains(['\r', '\n', '\0']) {
        return Err(Denial::auth_unavailable());
    }
    let value = Zeroizing::new(format!("{prefix}{key}"));
    let redact = vec![Zeroizing::new(key.to_owned()), value.clone()];
    Ok((value, redact))
}

#[cfg(test)]
#[path = "upstream_policy_tests.rs"]
mod tests;
