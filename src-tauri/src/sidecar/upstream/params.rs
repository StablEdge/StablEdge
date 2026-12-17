//! 解析 `net.upstream` 的 `params`（契约见 `ipc::sidecar_pipe_upstream`）。内容来自 sidecar，不可信：
//! 类型不对、头名头值非法一律回 `UPSTREAM_REQUEST_INVALID`；URL 不合规回 `UPSTREAM_URL_INVALID`。
//! 由连接本身管的头（Host、Content-Length、逐跳头、代理鉴权）直接丢掉，由宿主的 HTTP 栈重新生成。

use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde_json::Value;

use super::authority::UpstreamAuth;
use super::origin::NormalizedOrigin;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_upstream::{fields as f, limits};
use crate::sidecar::pipe::wire::PipeErr;

/// 允许的 HTTP 方法。
const ALLOWED_METHODS: &[Method] = &[
    Method::GET,
    Method::HEAD,
    Method::POST,
    Method::PUT,
    Method::PATCH,
    Method::DELETE,
    Method::OPTIONS,
];

/// sidecar 给了也丢掉的请求头（小写）。
const DROPPED_HEADERS: &[&str] = &[
    "host",
    "content-length",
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

#[derive(Debug)]
pub(crate) struct UpstreamRequest {
    pub method: Method,
    pub url: url::Url,
    pub origin: NormalizedOrigin,
    pub headers: HeaderMap,
    pub auth: Option<UpstreamAuth>,
    pub connect_timeout: Duration,
    pub read_timeout: Duration,
}

fn invalid(message: impl Into<String>) -> PipeErr {
    PipeErr::new(codes::UPSTREAM_REQUEST_INVALID, message)
}

fn text<'a>(params: &'a Value, name: &str) -> Result<&'a str, PipeErr> {
    params
        .get(name)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| invalid(format!("{name} must be a non-empty string")))
}

pub(crate) fn parse(params: &Value) -> Result<UpstreamRequest, PipeErr> {
    let method = Method::from_bytes(text(params, f::METHOD)?.as_bytes())
        .ok()
        .filter(|m| ALLOWED_METHODS.contains(m))
        .ok_or_else(|| invalid("unsupported HTTP method"))?;
    let (url, origin) = parse_url(text(params, f::URL)?)?;
    Ok(UpstreamRequest {
        method,
        url,
        origin,
        headers: parse_headers(params.get(f::HEADERS))?,
        auth: parse_auth(params.get(f::AUTH))?,
        connect_timeout: timeout(
            params,
            f::CONNECT_TIMEOUT_MS,
            limits::DEFAULT_CONNECT_TIMEOUT_MS,
        )?,
        read_timeout: timeout(params, f::READ_TIMEOUT_MS, limits::DEFAULT_READ_TIMEOUT_MS)?,
    })
}

fn parse_url(raw: &str) -> Result<(url::Url, NormalizedOrigin), PipeErr> {
    let url_invalid = || PipeErr::new(codes::UPSTREAM_URL_INVALID, "invalid upstream URL");
    let mut url = url::Url::parse(raw.trim()).map_err(|_| url_invalid())?;
    // origin 规范化同时卡住 scheme、用户名密码和空 host。
    let origin = NormalizedOrigin::parse(url.as_str()).ok_or_else(url_invalid)?;
    url.set_fragment(None);
    Ok((url, origin))
}

fn parse_headers(raw: Option<&Value>) -> Result<HeaderMap, PipeErr> {
    let mut headers = HeaderMap::new();
    let pairs = match raw {
        None | Some(Value::Null) => return Ok(headers),
        Some(Value::Array(pairs)) => pairs,
        Some(_) => return Err(invalid("headers must be a list of [name, value] pairs")),
    };
    for pair in pairs {
        let (Some(name), Some(value)) = (
            pair.get(0).and_then(Value::as_str),
            pair.get(1).and_then(Value::as_str),
        ) else {
            return Err(invalid(
                "each header must be a [name, value] pair of strings",
            ));
        };
        let name =
            HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid("invalid header name"))?;
        if DROPPED_HEADERS.contains(&name.as_str()) {
            continue;
        }
        let value = HeaderValue::from_str(value).map_err(|_| invalid("invalid header value"))?;
        headers.append(name, value);
    }
    Ok(headers)
}

fn parse_auth(raw: Option<&Value>) -> Result<Option<UpstreamAuth>, PipeErr> {
    match raw {
        None | Some(Value::Null) => Ok(None),
        Some(auth @ Value::Object(_)) => Ok(Some(UpstreamAuth {
            key_ref: text(auth, f::KEY_REF)?.to_owned(),
            auth_style: text(auth, f::AUTH_STYLE)?.to_owned(),
        })),
        Some(_) => Err(invalid("auth must be an object")),
    }
}

fn timeout(params: &Value, name: &str, default_ms: u64) -> Result<Duration, PipeErr> {
    let ms = match params.get(name) {
        None | Some(Value::Null) => default_ms,
        Some(value) => value
            .as_u64()
            .filter(|ms| *ms > 0)
            .ok_or_else(|| invalid(format!("{name} must be a positive integer")))?,
    };
    Ok(Duration::from_millis(ms.min(limits::MAX_TIMEOUT_MS)))
}
