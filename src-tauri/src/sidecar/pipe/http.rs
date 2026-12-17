//! 宿主经管道调 sidecar 现有 HTTP 接口（对齐稿 v0.1 §2.2 第一段，方法和字段见
//! `ipc::sidecar_pipe_http`）。这一层替掉原来的回环 reqwest：调用点给方法、路径、头和体，拿回状态码、
//! 响应头和响应体；HTTP 状态码照旧由调用方判断，管道层只在传输出错时回 [`PipeErr`]。
//!
//! 超时语义和原来 reqwest 按请求设超时一致：[`HttpRequest::timeout`] 是整次调用（含读完响应体）的
//! 上限，作为 `deadline_ms` 发给 sidecar，宿主这边同样按它等每一块；`None` 不设上限（SSE 长流），
//! 由上层的静默回收和取消收。

use std::time::Duration;

use futures_util::Stream;
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::calls::{ChannelBlob, StreamItem};
use super::rpc::{PipeStream, SidecarRpc};
use super::wire::PipeErr;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_http::{fields, methods};

pub(crate) const CONTENT_TYPE: &str = "content-type";
const JSON_CONTENT_TYPE: &str = "application/json";
/// 只用来借 `Url` 做百分号编码和规范化的占位源；不会发到网络上。
const ENCODE_BASE: &str = "http://sidecar";

pub(crate) struct HttpRequest {
    pub method: Method,
    /// 以 `/` 开头，可以带 `?查询串`；未编码的字符发出前按百分号编码。
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    pub timeout: Option<Duration>,
    /// 宿主自己发的请求（sidecar 的 S/I 级接口只认这种）。替前端代发的永远为 `false`。
    pub internal: bool,
}

impl HttpRequest {
    pub(crate) fn new(method: Method, path: impl Into<String>, timeout: Option<Duration>) -> Self {
        Self {
            method,
            path: path.into(),
            headers: Vec::new(),
            body: None,
            timeout,
            internal: false,
        }
    }

    /// 标成宿主自己发的请求。只能用在宿主内部的调用点，前端代理不许用。
    pub(crate) fn host_internal(mut self) -> Self {
        self.internal = true;
        self
    }

    pub(crate) fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    /// JSON 请求体，顺带设 `content-type`。
    pub(crate) fn json(self, body: &impl serde::Serialize) -> Result<Self, PipeErr> {
        let bytes = serde_json::to_vec(body)
            .map_err(|e| PipeErr::new(codes::INTERNAL, format!("encode json body: {e}")))?;
        let mut request = self.header(CONTENT_TYPE, JSON_CONTENT_TYPE);
        request.body = Some(bytes);
        Ok(request)
    }

    fn params(&self) -> Result<Value, PipeErr> {
        let (path, query) = encode_path(&self.path)?;
        let mut params = json!({
            fields::METHOD: self.method.as_str(),
            fields::PATH: path,
            fields::QUERY: query,
            fields::HEADERS: self.headers.iter().map(|(k, v)| [k, v]).collect::<Vec<_>>(),
        });
        if self.internal {
            params[fields::INTERNAL] = Value::Bool(true);
        }
        Ok(params)
    }
}

/// 把调用方给的路径拆成百分号编码后的路径和查询串（`.`、`..` 段顺带规范掉）。
pub(crate) fn encode_path(raw: &str) -> Result<(String, String), PipeErr> {
    if !raw.starts_with('/') {
        return Err(PipeErr::new(
            codes::INTERNAL,
            format!("http path must start with '/': {raw:?}"),
        ));
    }
    let url = reqwest::Url::parse(&format!("{ENCODE_BASE}{raw}"))
        .map_err(|e| PipeErr::new(codes::INTERNAL, format!("bad http path {raw:?}: {e}")))?;
    Ok((
        url.path().to_owned(),
        url.query().unwrap_or_default().to_owned(),
    ))
}

impl HttpRequest {
    /// 原样的请求体（如 multipart），`content_type` 由调用方给。
    pub(crate) fn body(self, content_type: &str, bytes: Vec<u8>) -> Self {
        let mut request = self.header(CONTENT_TYPE, content_type);
        request.body = Some(bytes);
        request
    }
}

pub(crate) struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: PipeStream,
}

impl HttpResponse {
    pub(crate) fn status(&self) -> u16 {
        self.status
    }

    pub(crate) fn is_success(&self) -> bool {
        reqwest::StatusCode::from_u16(self.status).is_ok_and(|s| s.is_success())
    }

    /// 第一个同名响应头（不分大小写）。
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// 响应体的下一块；`None` 表示读完。
    pub(crate) async fn chunk(&mut self) -> Result<Option<Vec<u8>>, PipeErr> {
        match self.body.next().await {
            None => Ok(None),
            Some(Ok(StreamItem::Binary(bytes))) => Ok(Some(bytes)),
            Some(Ok(other)) => {
                self.body.cancel();
                Err(PipeErr::protocol(format!(
                    "http body carried a non-binary item: {other:?}"
                )))
            }
            Some(Err(err)) => Err(err),
        }
    }

    /// 读完整个响应体。
    pub(crate) async fn bytes(mut self) -> Result<Vec<u8>, PipeErr> {
        let mut all = Vec::new();
        while let Some(bytes) = self.chunk().await? {
            all.extend(bytes);
        }
        Ok(all)
    }

    pub(crate) async fn json<T: DeserializeOwned>(self) -> Result<T, PipeErr> {
        let bytes = self.bytes().await?;
        serde_json::from_slice(&bytes)
            .map_err(|e| PipeErr::new(codes::INTERNAL, format!("decode json body: {e}")))
    }

    /// 响应体按块的流（SSE 解析沿用原来吃 `bytes_stream` 的写法）。丢弃时没读完就自动 `cancel`。
    pub(crate) fn into_stream(self) -> impl Stream<Item = Result<Vec<u8>, PipeErr>> + Send {
        futures_util::stream::unfold(Some(self), |state| async move {
            let mut response = state?;
            match response.chunk().await {
                Ok(Some(bytes)) => Some((Ok(bytes), Some(response))),
                Ok(None) => None,
                Err(err) => Some((Err(err), None)),
            }
        })
    }
}

fn head_of(value: &Value) -> Result<(u16, Vec<(String, String)>), PipeErr> {
    let status = value[fields::STATUS]
        .as_u64()
        .and_then(|s| u16::try_from(s).ok())
        .ok_or_else(|| PipeErr::protocol("http head without a status"))?;
    let headers = value[fields::HEADERS]
        .as_array()
        .map(|pairs| {
            pairs
                .iter()
                .filter_map(|pair| {
                    let name = pair.get(0)?.as_str()?;
                    let value = pair.get(1)?.as_str()?;
                    Some((name.to_owned(), value.to_owned()))
                })
                .collect()
        })
        .unwrap_or_default();
    Ok((status, headers))
}

impl SidecarRpc {
    /// 发一个 HTTP 请求，等到响应头。响应体用 [`HttpResponse`] 再读。
    pub(crate) async fn http(&self, request: HttpRequest) -> Result<HttpResponse, PipeErr> {
        let params = request.params()?;
        let blob = request.body.map(ChannelBlob::Bytes);
        let timeout = request.timeout;
        let mut body = self
            .open_stream(methods::HTTP, params, blob, timeout, timeout)
            .await?;
        let head = match body.next().await {
            Some(Ok(StreamItem::Chunk(value))) => head_of(&value),
            Some(Ok(other)) => Err(PipeErr::protocol(format!(
                "http answered without a head: {other:?}"
            ))),
            Some(Err(err)) => Err(err),
            None => Err(PipeErr::protocol("http stream ended before the head")),
        };
        let (status, headers) = head.inspect_err(|_| body.cancel())?;
        Ok(HttpResponse {
            status,
            headers,
            body,
        })
    }
}
