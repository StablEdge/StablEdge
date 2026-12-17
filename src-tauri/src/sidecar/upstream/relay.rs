//! 出口中继 `net.upstream`（对齐稿 v0.1 §3.4）：sidecar 发起、宿主执行的出站 HTTP。
//!
//! 每个请求：解析 `params` → 问 [`UpstreamAuthority`] 拿放行范围和代填头 → 按范围卡 scheme、解析并
//! 判每个地址、钉住 → 收齐请求体 → 写代填头（先删同名头，标 sensitive，要求上游不压缩以便打码）
//! → 发出，不跟随跳转 → 回 `chunk{status, headers}`，再把响应体按块打码后发二进制 → `end`。
//!
//! - 只处理通用 HTTP，不认任何供应商；鉴权描述由实现方查表，这里不信 sidecar 给的。
//! - 回环、私网服务（用户确认过的 TrustedLocal）不走系统代理；公网走默认出站栈（含环境代理）。
//! - 审计见 [`super::audit`]。

use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT_ENCODING, CONTENT_LENGTH};
use serde_json::{json, Value};

use super::audit::Audit;
use super::authority::{self, HeaderFill, UpstreamAuthority, UpstreamDenied, UpstreamTarget};
use super::origin::NormalizedOrigin;
use super::params::{self, UpstreamRequest};
use super::pin;
use super::redact::Redactor;
use super::scope::{check_scheme, UpstreamScope};
use crate::ipc::sidecar_pipe::methods;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_upstream::{fields as f, limits};
use crate::plugin::host_net::address_policy::{system_lookup, HostLookup};
use crate::sidecar::pipe::flow::StreamOut;
use crate::sidecar::pipe::handlers::{HostCall, PipeHandlers, Reply};
use crate::sidecar::pipe::incoming::BlobRx;
use crate::sidecar::pipe::wire::PipeErr;

const MAX_BODY: usize = limits::MAX_REQUEST_BODY_BYTES as usize;
/// 代填时要求上游不压缩：压缩过的字节里认不出 Key，打码会漏。
const IDENTITY_ENCODING: &str = "identity";

/// 用哪个 [`UpstreamAuthority`]。
enum AuthoritySource {
    /// 已装的实现（Me 在 `me` feature 里装；没装就是团队版默认）。
    Installed,
    /// 单测指定。
    #[cfg(test)]
    Fixed(Option<Arc<dyn UpstreamAuthority>>),
}

pub(crate) struct Relay {
    authority: AuthoritySource,
    lookup: HostLookup,
}

/// 把 `net.upstream` 登记进宿主侧方法表（建管道会话前调用）。
pub(crate) fn register(handlers: &mut PipeHandlers) {
    register_with(
        handlers,
        Relay {
            authority: AuthoritySource::Installed,
            lookup: system_lookup(),
        },
    );
}

pub(crate) fn register_with(handlers: &mut PipeHandlers, relay: Relay) {
    let relay = Arc::new(relay);
    handlers.register(methods::NET_UPSTREAM, move |call| {
        let relay = relay.clone();
        async move { relay.handle(call).await }
    });
}

impl Relay {
    #[cfg(test)]
    pub(crate) fn fixed(authority: Option<Arc<dyn UpstreamAuthority>>, lookup: HostLookup) -> Self {
        Self {
            authority: AuthoritySource::Fixed(authority),
            lookup,
        }
    }

    fn authority(&self) -> Option<&dyn UpstreamAuthority> {
        match &self.authority {
            AuthoritySource::Installed => authority::installed(),
            #[cfg(test)]
            AuthoritySource::Fixed(authority) => authority.as_deref(),
        }
    }

    async fn handle(&self, mut call: HostCall) -> Result<Reply, PipeErr> {
        let request = params::parse(&call.params)?;
        let mut audit = Audit::new(request.origin.clone(), request.method.clone());
        let result = self
            .forward(request, call.blob.take(), &call.out, &mut audit)
            .await;
        match &result {
            Ok(_) => audit.ok(),
            Err(err) => audit.failed(&err.code),
        }
        result
    }

    async fn forward(
        &self,
        request: UpstreamRequest,
        blob: Option<BlobRx>,
        out: &StreamOut,
        audit: &mut Audit,
    ) -> Result<Reply, PipeErr> {
        let UpstreamRequest {
            method,
            url,
            origin,
            mut headers,
            auth,
            connect_timeout,
            read_timeout,
        } = request;
        let target = UpstreamTarget {
            method: method.clone(),
            origin: origin.clone(),
            path: url.path().to_owned(),
        };
        let grant = authority::resolve(self.authority(), &target, auth.as_ref())
            .await
            .map_err(denied)?;
        check_scheme(grant.scope, &url).map_err(|code| pin::denied(code, origin.as_str()))?;
        let pinned =
            pin::resolve(&url, &origin, grant.scope, connect_timeout, &self.lookup).await?;
        let body = read_body(blob).await?;
        audit.request_bytes = body.as_ref().map_or(0, Vec::len);
        let redactor = fill_headers(&mut headers, grant.fill)?;
        let mut outgoing = client(grant.scope, connect_timeout, pinned)?
            .request(method, url)
            .headers(headers);
        if let Some(body) = body {
            outgoing = outgoing.body(body);
        }
        let response = tokio::time::timeout(connect_timeout + read_timeout, outgoing.send())
            .await
            .map_err(|_| timed_out(&origin))?
            .map_err(|e| send_failed(&origin, e))?;
        audit.status = Some(response.status().as_u16());
        out.chunk(head(&response, &redactor)).await?;
        pump(response, redactor, read_timeout, out, audit, &origin).await?;
        Ok(Reply::Streamed)
    }
}

fn denied(err: UpstreamDenied) -> PipeErr {
    match err.origin {
        Some(origin) => pin::denied(err.code, &origin),
        None => PipeErr::new(err.code, "upstream request denied"),
    }
}

fn timed_out(origin: &NormalizedOrigin) -> PipeErr {
    PipeErr::new(codes::TIMEOUT, format!("{origin} timed out"))
}

/// 错误链拼成一行（不带 URL：路径、查询串不进管道和日志）。
fn describe(err: reqwest::Error) -> String {
    let err = err.without_url();
    let mut text = err.to_string();
    let mut source = std::error::Error::source(&err);
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

fn send_failed(origin: &NormalizedOrigin, err: reqwest::Error) -> PipeErr {
    if err.is_timeout() {
        return timed_out(origin);
    }
    let message = format!("{origin}: {}", describe(err));
    PipeErr::new(codes::UPSTREAM_CONNECT_FAILED, message)
}

async fn read_body(blob: Option<BlobRx>) -> Result<Option<Vec<u8>>, PipeErr> {
    let Some(mut blob) = blob else {
        return Ok(None);
    };
    let mut body = Vec::new();
    while let Some(piece) = blob.next().await {
        if body.len() + piece.len() > MAX_BODY {
            let message = format!("request body exceeds {MAX_BODY} bytes");
            return Err(PipeErr::new(codes::UPSTREAM_REQUEST_INVALID, message));
        }
        body.extend_from_slice(&piece);
    }
    Ok(Some(body))
}

/// 写代填头，返回回包用的打码器（不代填就是直通）。
fn fill_headers(headers: &mut HeaderMap, fill: Option<HeaderFill>) -> Result<Redactor, PipeErr> {
    let Some(fill) = fill else {
        return Ok(Redactor::new(std::iter::empty()));
    };
    let mut value = HeaderValue::from_str(&fill.value).map_err(|_| {
        tracing::error!(header = %fill.name, "[upstream] filled header value is not a valid header");
        PipeErr::new(codes::UPSTREAM_AUTH_UNAVAILABLE, "credential could not be applied")
    })?;
    value.set_sensitive(true);
    // 组件为了过 SDK 的非空校验会填占位值：先删同名头，占位值不出站。
    headers.remove(&fill.name);
    headers.insert(fill.name.clone(), value);
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static(IDENTITY_ENCODING));
    Ok(Redactor::new(fill.redact.iter().chain([&fill.value])))
}

fn client(
    scope: UpstreamScope,
    connect_timeout: Duration,
    pinned: Option<(String, Vec<std::net::SocketAddr>)>,
) -> Result<reqwest::Client, PipeErr> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(connect_timeout);
    if scope == UpstreamScope::TrustedLocal {
        builder = builder.no_proxy();
    }
    if let Some((domain, addrs)) = &pinned {
        builder = builder.resolve_to_addrs(domain, addrs);
    }
    builder
        .build()
        .map_err(|e| PipeErr::new(codes::INTERNAL, format!("build upstream client: {e}")))
}

/// 回包首块。打码会改长度，所以打码时不带 Content-Length。
fn head(response: &reqwest::Response, redactor: &Redactor) -> Value {
    let redacting = !redactor.is_passthrough();
    let headers: Vec<Value> = response
        .headers()
        .iter()
        .filter(|(name, _)| !(redacting && *name == CONTENT_LENGTH))
        .map(|(name, value)| {
            let value = redactor.redact_str(&String::from_utf8_lossy(value.as_bytes()));
            json!([name.as_str(), value])
        })
        .collect();
    json!({ f::STATUS: response.status().as_u16(), f::HEADERS: headers })
}

async fn pump(
    response: reqwest::Response,
    mut redactor: Redactor,
    read_timeout: Duration,
    out: &StreamOut,
    audit: &mut Audit,
    origin: &NormalizedOrigin,
) -> Result<(), PipeErr> {
    let mut body = response.bytes_stream();
    while let Some(piece) = tokio::time::timeout(read_timeout, body.next())
        .await
        .map_err(|_| timed_out(origin))?
    {
        let piece = piece.map_err(|e| {
            let message = format!("{origin}: {}", describe(e));
            PipeErr::new(codes::UPSTREAM_READ_FAILED, message)
        })?;
        audit.response_bytes += piece.len();
        send(out, redactor.push(&piece)).await?;
    }
    send(out, redactor.finish()).await
}

async fn send(out: &StreamOut, bytes: Vec<u8>) -> Result<(), PipeErr> {
    if bytes.is_empty() {
        return Ok(());
    }
    out.binary(&bytes).await
}

#[cfg(test)]
#[path = "relay_tests.rs"]
mod tests;
