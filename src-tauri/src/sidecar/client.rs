//! 宿主发往 sidecar 的请求客户端（0.4.7 管道第四笔，替掉回环 reqwest 的 `LoopbackHttp`）。
//!
//! 请求经当前这一代的私有管道走 `http` 方法（[`super::pipe::http`]），sidecar 不再监听端口，也不再
//! 需要令牌。写法尽量贴着原来的 reqwest：`SidecarHttp::new(超时).post(路径).json(&体).send()`，
//! 响应有 `status()`、`error_for_status()`、`json()`、`bytes()`、`text()`、`bytes_stream()`。
//!
//! - **代际**：[`SidecarHttp::pinned`] 只发给指定的那一代，换代后回 `PIPE_PEER_GONE`，不会把旧请求
//!   错发给新 sidecar（原来 `port_guard` 拦旧端口的职责）。不 pin 时发给当前活着的那一代。
//! - **宿主内部**：[`SidecarHttp::host_internal`] 标出宿主自己发的请求，sidecar 的 S/I 级接口（取消、
//!   插话、子代理、安装校验等）只认这种。替前端代发的请求（`commands::sidecar` 代理）不许用。

use std::fmt;
use std::time::Duration;

use futures_util::stream::BoxStream;
use futures_util::StreamExt;
use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;

use super::pipe::http::{HttpRequest, HttpResponse};
use super::pipe::lifecycle;
use super::pipe::rpc::SidecarRpc;
use super::pipe::wire::PipeErr;
use crate::ipc::sidecar_pipe_codes as codes;

/// 发往 sidecar 的失败：传输层（管道）错误，或 [`SidecarResponse::error_for_status`] 的非 2xx。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SidecarHttpError {
    code: String,
    message: String,
    status: Option<StatusCode>,
}

impl SidecarHttpError {
    fn from_status(status: StatusCode) -> Self {
        Self {
            code: String::new(),
            message: format!("HTTP status {status}"),
            status: Some(status),
        }
    }

    /// 管道错误码（`PIPE_*`）；非 2xx 时为空串。
    pub(crate) fn code(&self) -> &str {
        &self.code
    }

    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) fn is_timeout(&self) -> bool {
        self.code == codes::TIMEOUT
    }

    #[cfg(test)]
    pub(crate) fn status(&self) -> Option<StatusCode> {
        self.status
    }
}

impl From<PipeErr> for SidecarHttpError {
    fn from(err: PipeErr) -> Self {
        Self {
            code: err.code,
            message: err.message,
            status: None,
        }
    }
}

impl fmt::Display for SidecarHttpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.status.is_some() {
            f.write_str(&self.message)
        } else {
            write!(f, "{}: {}", self.code, self.message)
        }
    }
}

impl std::error::Error for SidecarHttpError {}

/// 当前活着的那一代的代际号；没有在跑的 sidecar 时为 `None`。
/// 宿主以 `AppState::sidecar_generation` 为准，这里只供单测核对管道句柄。
#[cfg(test)]
pub(crate) fn current_generation() -> Option<u64> {
    lifecycle::current().map(|rpc| rpc.generation())
}

/// 从当前句柄里挑出要发的那一代；`current` 由调用方传入（单测不碰全局句柄）。
fn resolve(
    current: Option<SidecarRpc>,
    generation: Option<u64>,
) -> Result<SidecarRpc, SidecarHttpError> {
    let Some(rpc) = current else {
        return Err(PipeErr::new(codes::PEER_GONE, "sidecar is not running").into());
    };
    match generation {
        Some(wanted) if wanted != rpc.generation() => Err(PipeErr::new(
            codes::PEER_GONE,
            format!(
                "sidecar generation {wanted} was replaced by {}",
                rpc.generation()
            ),
        )
        .into()),
        _ => Ok(rpc),
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct SidecarHttp {
    timeout: Option<Duration>,
    generation: Option<u64>,
    internal: bool,
}

impl SidecarHttp {
    /// `timeout` 是整次请求（含读完响应体）的上限；`None` 不设（SSE 长流）。
    pub(crate) fn new(timeout: Option<Duration>) -> Self {
        Self {
            timeout,
            ..Self::default()
        }
    }

    pub(crate) fn with_timeout(timeout: Duration) -> Self {
        Self::new(Some(timeout))
    }

    /// 只发给这一代；换代了回 `PIPE_PEER_GONE`。
    pub(crate) fn pinned(mut self, generation: u64) -> Self {
        self.generation = Some(generation);
        self
    }

    /// 宿主自己发的请求（见模块说明）。
    pub(crate) fn host_internal(mut self) -> Self {
        self.internal = true;
        self
    }

    pub(crate) fn request(&self, method: Method, path: impl Into<String>) -> SidecarRequest {
        let mut request = HttpRequest::new(method, path, self.timeout);
        if self.internal {
            request = request.host_internal();
        }
        SidecarRequest {
            generation: self.generation,
            inner: Ok(request),
        }
    }

    pub(crate) fn get(&self, path: impl Into<String>) -> SidecarRequest {
        self.request(Method::GET, path)
    }

    pub(crate) fn post(&self, path: impl Into<String>) -> SidecarRequest {
        self.request(Method::POST, path)
    }

    pub(crate) fn put(&self, path: impl Into<String>) -> SidecarRequest {
        self.request(Method::PUT, path)
    }
}

/// 一个待发的请求。体编码失败等错误推迟到 [`SidecarRequest::send`] 再报，和 reqwest 一样。
pub(crate) struct SidecarRequest {
    generation: Option<u64>,
    inner: Result<HttpRequest, PipeErr>,
}

impl SidecarRequest {
    pub(crate) fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.inner = self.inner.map(|request| request.header(name, value));
        self
    }

    pub(crate) fn json<T: serde::Serialize + ?Sized>(mut self, body: &T) -> Self {
        self.inner = self.inner.and_then(|request| request.json(&body));
        self
    }

    /// 原样的请求体（如 multipart），`content_type` 由调用方给。
    pub(crate) fn body(mut self, content_type: &str, bytes: Vec<u8>) -> Self {
        self.inner = self.inner.map(|request| request.body(content_type, bytes));
        self
    }

    pub(crate) async fn send(self) -> Result<SidecarResponse, SidecarHttpError> {
        let rpc = resolve(lifecycle::current(), self.generation)?;
        self.send_via(&rpc).await
    }

    async fn send_via(self, rpc: &SidecarRpc) -> Result<SidecarResponse, SidecarHttpError> {
        let request = self.inner?;
        Ok(SidecarResponse(rpc.http(request).await?))
    }
}

pub(crate) struct SidecarResponse(HttpResponse);

impl SidecarResponse {
    pub(crate) fn status(&self) -> StatusCode {
        StatusCode::from_u16(self.0.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
    }

    /// 非 2xx 转成错误（响应体丢弃），同 reqwest 的 `error_for_status`。
    pub(crate) fn error_for_status(self) -> Result<Self, SidecarHttpError> {
        let status = self.status();
        if status.is_success() {
            Ok(self)
        } else {
            Err(SidecarHttpError::from_status(status))
        }
    }

    /// 第一个同名响应头（不分大小写）。
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.0.header(name)
    }

    pub(crate) async fn json<T: DeserializeOwned>(self) -> Result<T, SidecarHttpError> {
        Ok(self.0.json().await?)
    }

    pub(crate) async fn bytes(self) -> Result<Vec<u8>, SidecarHttpError> {
        Ok(self.0.bytes().await?)
    }

    /// 响应体按 UTF-8 解码（坏字节替换掉，同 reqwest 的 `text`）。
    pub(crate) async fn text(self) -> Result<String, SidecarHttpError> {
        let bytes = self.bytes().await?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    /// 响应体按块的流（已装箱，可直接在 `select!` 里 `next()`）；丢弃时没读完就自动取消。
    pub(crate) fn bytes_stream(self) -> BoxStream<'static, Result<Vec<u8>, SidecarHttpError>> {
        self.0
            .into_stream()
            .map(|item| item.map_err(Into::into))
            .boxed()
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
