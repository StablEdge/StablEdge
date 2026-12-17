//! 一次性本机回调监听：`http://127.0.0.1:<随机端口>/callback`。
//!
//! 只绑 IPv4 回环、只认 `GET /callback`；`state` 常量时间比较，不符的请求回失败页并继续等
//! （防止本机别的进程用伪造请求打断登录）；带 `iss` 时核对授权服务器（RFC 9207）。收到有效回调
//! 或超时（10 分钟）就关。授权码不进日志。纯终端下也收用户粘回来的整条回调地址（[`Loopback::wait_or`]、
//! [`parse_callback_url`]），校验与回环请求相同。

use super::super::codes::McpResult;
use super::super::constants_oauth::{
    OAUTH_CALLBACK_HTML_FAIL, OAUTH_CALLBACK_HTML_OK, OAUTH_CALLBACK_MAX_HEAD_BYTES,
    OAUTH_CALLBACK_PATH, OAUTH_CALLBACK_READ_TIMEOUT, OAUTH_LOOPBACK_HOST,
};
use super::pkce::state_matches;
use super::{failed, safe_error_code};
use std::future::Future;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// 一次回调请求的判定。
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    Code(String),
    /// 用户拒绝或授权服务器报错（`error=access_denied` 等）。
    Denied(String),
    /// 不是回调路径（如浏览器顺带请求的 favicon）。
    Ignore,
    /// state 缺失 / 不符，或 `iss` 不符。
    Rejected,
}

/// 回调期望值。
pub struct Expect<'a> {
    pub state: &'a str,
    pub issuer: &'a str,
    /// 授权服务器声明了 `authorization_response_iss_parameter_supported`：缺 `iss` 也拒绝。
    pub iss_required: bool,
}

pub struct Loopback {
    listener: TcpListener,
    pub redirect_uri: String,
}

impl Loopback {
    pub async fn bind() -> McpResult<Self> {
        let listener = TcpListener::bind((OAUTH_LOOPBACK_HOST, 0))
            .await
            .map_err(|_| failed("callback", "cannot listen on loopback"))?;
        let port = listener
            .local_addr()
            .map_err(|_| failed("callback", "cannot read the loopback port"))?
            .port();
        Ok(Self {
            listener,
            redirect_uri: format!("http://{OAUTH_LOOPBACK_HOST}:{port}{OAUTH_CALLBACK_PATH}"),
        })
    }

    /// 等到有效回调（返回授权码）、用户拒绝或超时；另外也收 `manual` 给出的整条回调地址（纯终端下浏览器跳不到本机端口，
    /// 用户把地址栏粘回来；方案 C O1）。粘回来的地址按 [`parse_callback_url`] 判定；`manual` 给
    /// `None`（粘贴端已关）就只等回环。
    pub async fn wait_or<F>(
        self,
        expect: &Expect<'_>,
        timeout: Duration,
        manual: F,
    ) -> McpResult<String>
    where
        F: Future<Output = Option<String>>,
    {
        let redirect_uri = self.redirect_uri.clone();
        let pasted = async {
            let Some(raw) = manual.await else {
                return std::future::pending().await;
            };
            match parse_callback_url(&raw, &redirect_uri, expect) {
                Callback::Code(code) => Ok(code),
                Callback::Denied(code) => Err(failed("authorize", code)),
                Callback::Ignore | Callback::Rejected => {
                    Err(failed("callback", "the pasted address is not this sign-in"))
                }
            }
        };
        let listening = async {
            loop {
                let Ok((stream, _)) = self.listener.accept().await else {
                    continue;
                };
                match serve_one(stream, expect).await {
                    Some(Callback::Code(code)) => return Ok(code),
                    Some(Callback::Denied(code)) => return Err(failed("authorize", code)),
                    _ => continue,
                }
            }
        };
        let waiting = async {
            tokio::select! {
                outcome = listening => outcome,
                outcome = pasted => outcome,
            }
        };
        tokio::time::timeout(timeout, waiting)
            .await
            .map_err(|_| failed("authorize", "timed out waiting for the browser"))?
    }
}

async fn serve_one(mut stream: TcpStream, expect: &Expect<'_>) -> Option<Callback> {
    let head = tokio::time::timeout(OAUTH_CALLBACK_READ_TIMEOUT, read_head(&mut stream))
        .await
        .ok()??;
    let outcome = parse_callback(&head, expect);
    let (status, body) = match &outcome {
        Callback::Code(_) => ("200 OK", OAUTH_CALLBACK_HTML_OK),
        Callback::Ignore => ("404 Not Found", ""),
        Callback::Denied(_) | Callback::Rejected => ("400 Bad Request", OAUTH_CALLBACK_HTML_FAIL),
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    Some(outcome)
}

async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if buf.len() > OAUTH_CALLBACK_MAX_HEAD_BYTES {
            return None;
        }
    }
    String::from_utf8(buf).ok()
}

/// 纯函数：按请求头判定回调。
pub fn parse_callback(head: &str, expect: &Expect<'_>) -> Callback {
    let line = head.lines().next().unwrap_or_default();
    let mut parts = line.split(' ');
    let (Some(method), Some(target)) = (parts.next(), parts.next()) else {
        return Callback::Ignore;
    };
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if method != "GET" || path != OAUTH_CALLBACK_PATH {
        return Callback::Ignore;
    }
    let mut code = None;
    let mut state = None;
    let mut error = None;
    let mut iss = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        let slot = match key.as_ref() {
            "code" => &mut code,
            "state" => &mut state,
            "error" => &mut error,
            "iss" => &mut iss,
            _ => continue,
        };
        if slot.is_some() {
            // 同名参数重复：可疑，整体拒绝。
            return Callback::Rejected;
        }
        *slot = Some(value.into_owned());
    }
    if !state
        .as_deref()
        .is_some_and(|got| state_matches(expect.state, got))
    {
        return Callback::Rejected;
    }
    match iss.as_deref() {
        Some(got) if got.trim_end_matches('/') != expect.issuer.trim_end_matches('/') => {
            return Callback::Rejected;
        }
        None if expect.iss_required => return Callback::Rejected,
        _ => {}
    }
    if let Some(error) = error {
        let code = safe_error_code(&error);
        return Callback::Denied(if code.is_empty() {
            "denied".into()
        } else {
            code
        });
    }
    match code.filter(|c| !c.is_empty()) {
        Some(code) => Callback::Code(code),
        None => Callback::Rejected,
    }
}

/// 纯函数：粘回来的整条回调地址。scheme / host / port / path 要与 `redirect_uri` 一致、不带
/// 用户名和片段，其余与 [`parse_callback`] 同（state 常量时间比较、`iss` 核对、参数不许重复）。
/// 对不上一律 [`Callback::Rejected`]（不会是 `Ignore`）。
pub fn parse_callback_url(raw: &str, redirect_uri: &str, expect: &Expect<'_>) -> Callback {
    let (Ok(url), Ok(expected)) = (url::Url::parse(raw.trim()), url::Url::parse(redirect_uri))
    else {
        return Callback::Rejected;
    };
    let same_target = url.scheme() == expected.scheme()
        && url.host_str() == expected.host_str()
        && url.port_or_known_default() == expected.port_or_known_default()
        && url.path() == expected.path()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none();
    if !same_target {
        return Callback::Rejected;
    }
    let head = format!(
        "GET {}?{} HTTP/1.1",
        url.path(),
        url.query().unwrap_or_default()
    );
    match parse_callback(&head, expect) {
        Callback::Ignore => Callback::Rejected,
        outcome => outcome,
    }
}

#[cfg(test)]
#[path = "loopback_tests.rs"]
mod tests;
