//! 出口代填与放行范围的扩展点（对齐稿 v0.1 §3.4）。
//!
//! 通用层（这里和 `net.upstream` 中继）只认 [`UpstreamAuthority`]：每个出站请求（带不带 `auth` 都一样）
//! 先调一次 `authorize`，拿到要写的头和放行范围，或者一个拒绝码。信任表、me-data、钥匙串都在实现方
//! （Me 的 `#[cfg(feature = "me")]` 适配层），通用层不读。
//!
//! - 没装实现（团队版）：带 `auth` 回 `UPSTREAM_AUTH_UNAVAILABLE`；不带的按 PublicHttpsOnly 放行。
//! - 实现返回的结果通用层再校一遍（[`checked`]）：没带 `auth` 却给了要写的头、头名是协议头，一律按
//!   `UPSTREAM_AUTH_UNAVAILABLE` 拒并记 error 日志，不把 Key 写出去。
//! - 写头、删同名头、`set_sensitive`、回包打码、不跟随跳转、解析后判 IP 并钉住，由中继做。

use std::sync::{Arc, OnceLock};

use futures_util::future::BoxFuture;
use reqwest::header::HeaderName;
use reqwest::Method;
use zeroize::Zeroizing;

use super::origin::NormalizedOrigin;
pub(crate) use super::scope::UpstreamScope;
use crate::ipc::sidecar_pipe_codes as codes;

/// 头值、打码片段都是明文，析构时清零。
pub(crate) type SecretHeader = Zeroizing<String>;

/// 代填头名不许用的协议头（小写）。宿主读 me-data 时实现方已校过，这里再兜一次。
const FORBIDDEN_FILL_HEADERS: &[&str] = &[
    "host",
    "cookie",
    "set-cookie",
    "content-length",
    "content-type",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
    "expect",
    "proxy-authorization",
    "proxy-connection",
];

/// 出站目标：方法、规范化 origin、路径（不含查询串）。
#[derive(Debug, Clone)]
pub(crate) struct UpstreamTarget {
    pub method: Method,
    pub origin: NormalizedOrigin,
    pub path: String,
}

/// sidecar 带来的鉴权引用。只拿来查表，内容不可信。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UpstreamAuth {
    pub key_ref: String,
    pub auth_style: String,
}

/// 要写进请求的一个头。`redact` 是回包、日志里要替换成 `***` 的明文（Key 本身、整段头值等）。
pub(crate) struct HeaderFill {
    pub name: HeaderName,
    pub value: SecretHeader,
    pub redact: Vec<SecretHeader>,
}

impl std::fmt::Debug for HeaderFill {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HeaderFill")
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// 放行：可选的代填头 + 放行范围。
#[derive(Debug)]
pub(crate) struct UpstreamGrant {
    pub fill: Option<HeaderFill>,
    pub scope: UpstreamScope,
}

impl UpstreamGrant {
    /// 不带 Key、只许公网 https（没装实现、不带 auth 时的默认）。
    pub(crate) fn public() -> Self {
        Self {
            fill: None,
            scope: UpstreamScope::PublicHttpsOnly,
        }
    }
}

/// 拒绝：`code` 取自 `ipc::sidecar_pipe_codes`；`ORIGIN_NOT_TRUSTED` 等带 origin（确认卡片要显示）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UpstreamDenied {
    pub code: &'static str,
    pub origin: Option<String>,
}

impl UpstreamDenied {
    pub(crate) fn auth_unavailable() -> Self {
        Self {
            code: codes::UPSTREAM_AUTH_UNAVAILABLE,
            origin: None,
        }
    }
}

/// 代填与放行范围的实现方。阻塞操作（取钥匙串）在实现里用 `spawn_blocking`。
pub(crate) trait UpstreamAuthority: Send + Sync {
    fn authorize<'a>(
        &'a self,
        target: &'a UpstreamTarget,
        auth: Option<&'a UpstreamAuth>,
    ) -> BoxFuture<'a, Result<UpstreamGrant, UpstreamDenied>>;
}

static INSTALLED: OnceLock<Arc<dyn UpstreamAuthority>> = OnceLock::new();

/// 装实现。只能装一次，要在 sidecar 启动前装；再装返回 `false` 并记 error 日志，旧的不变。
pub(crate) fn install(authority: Arc<dyn UpstreamAuthority>) -> bool {
    let installed = INSTALLED.set(authority).is_ok();
    if !installed {
        tracing::error!("[upstream] authority is already installed; ignoring the second install");
    }
    installed
}

/// 出口每个请求调一次：用已装的实现判断，没装走默认。
pub(crate) async fn authorize(
    target: &UpstreamTarget,
    auth: Option<&UpstreamAuth>,
) -> Result<UpstreamGrant, UpstreamDenied> {
    resolve(INSTALLED.get().map(Arc::as_ref), target, auth).await
}

/// 已装的实现（中继按请求取）。
pub(super) fn installed() -> Option<&'static dyn UpstreamAuthority> {
    INSTALLED.get().map(Arc::as_ref)
}

pub(super) async fn resolve(
    authority: Option<&dyn UpstreamAuthority>,
    target: &UpstreamTarget,
    auth: Option<&UpstreamAuth>,
) -> Result<UpstreamGrant, UpstreamDenied> {
    match authority {
        Some(authority) => checked(authority.authorize(target, auth).await?, auth.is_some()),
        None if auth.is_some() => Err(UpstreamDenied::auth_unavailable()),
        None => Ok(UpstreamGrant::public()),
    }
}

/// 通用层对实现结果的兜底校验。
fn checked(grant: UpstreamGrant, has_auth: bool) -> Result<UpstreamGrant, UpstreamDenied> {
    let Some(fill) = &grant.fill else {
        return Ok(grant);
    };
    if !has_auth {
        tracing::error!("[upstream] authority filled a header for a request without auth");
        return Err(UpstreamDenied::auth_unavailable());
    }
    if FORBIDDEN_FILL_HEADERS.contains(&fill.name.as_str()) {
        tracing::error!(header = %fill.name, "[upstream] authority tried to fill a protocol header");
        return Err(UpstreamDenied::auth_unavailable());
    }
    if fill.value.trim().is_empty() || fill.value.contains(['\r', '\n', '\0']) {
        tracing::error!(header = %fill.name, "[upstream] authority gave an empty or multi-line value");
        return Err(UpstreamDenied::auth_unavailable());
    }
    Ok(grant)
}

#[cfg(test)]
#[path = "authority_tests.rs"]
mod tests;
