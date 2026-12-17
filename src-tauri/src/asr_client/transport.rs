//! 转写 HTTP 传输层：生产走 reqwest（Bearer、禁止重定向、按请求设超时、文件流式上传）；
//! 测试换成脚本化实现。上层 [`super::AsrClient`] 只依赖 [`AsrTransport`]。
//! DAB 用租约里的地址与令牌、原始字节上传；本地核心（Me）用核心地址与调用令牌、multipart 上传。
//!
//! 日志与错误里不出现 URL、本机路径、文件名或音频内容。

use super::api::AsrApi;
use super::constants::{CONNECT_TIMEOUT, UPLOAD_CHUNK_BYTES};
use super::errors::{AsrError, AsrErrorKind};
use super::types::AsrBody;
use crate::credentials::CredentialLease;
use futures_util::future::BoxFuture;
use reqwest::header::{HeaderValue, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, RETRY_AFTER};
use reqwest::multipart::{Form, Part};
use reqwest::{Client, Method};
use std::time::Duration;
use tokio::io::AsyncReadExt;

/// 一次转写调用（`path` 不含接口前缀）。
#[derive(Debug, Clone)]
pub struct AsrRequest {
    pub method: Method,
    pub path: String,
    pub query: Vec<(&'static str, String)>,
    /// 额外请求头（如核心的用量归属头）。
    pub headers: Vec<(&'static str, String)>,
    pub upload: Option<AsrUpload>,
    pub timeout: Duration,
}

/// 请求体：音频字节流。`multipart` 为 `None` 时原样发（带 Content-Type 与 Content-Length），
/// 否则作为表单里的文件字段发。
#[derive(Debug, Clone)]
pub struct AsrUpload {
    pub body: AsrBody,
    pub content_type: &'static str,
    pub length: u64,
    pub multipart: Option<AsrMultipart>,
}

/// multipart 上传：文件字段名、交给服务端的文件名（只含扩展名）与其余表单字段。
#[derive(Debug, Clone, PartialEq)]
pub struct AsrMultipart {
    pub file_field: &'static str,
    pub filename: String,
    pub fields: Vec<(&'static str, String)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AsrReply {
    pub status: u16,
    pub body: Vec<u8>,
    /// `Retry-After` 响应头（秒）。
    pub retry_after: Option<Duration>,
}

pub trait AsrTransport: Send + Sync {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>>;
}

impl AsrTransport for Box<dyn AsrTransport> {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
        (**self).send(request)
    }
}

/// 测试里借用传输层，事后还能检查记录下的请求。
#[cfg(test)]
impl<T: AsrTransport> AsrTransport for &T {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
        (**self).send(request)
    }
}

pub struct ReqwestAsrTransport {
    client: Client,
    base_url: String,
    bearer: HeaderValue,
}

/// 连接失败、上传 / 请求超时都算网络错误（说明里去掉 URL）。
fn network(error: reqwest::Error) -> AsrError {
    AsrError::new(AsrErrorKind::Network, error.without_url().to_string())
}

impl ReqwestAsrTransport {
    pub fn new(lease: &CredentialLease) -> Result<Self, AsrError> {
        Self::for_api(AsrApi::Dab, &lease.agent_backend_url, &lease.token)
    }

    /// `base` 是服务根地址（DAB 租约里的地址，或本地核心地址），接口前缀按 `api` 加。
    pub(crate) fn for_api(api: AsrApi, base: &str, token: &str) -> Result<Self, AsrError> {
        let base = base.trim_end_matches('/');
        if base.is_empty() {
            return Err(AsrError::new(
                AsrErrorKind::Unavailable,
                "当前没有转写服务地址",
            ));
        }
        let mut bearer = HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| AsrError::new(AsrErrorKind::Unauthorized, "凭据格式不正确"))?;
        bearer.set_sensitive(true);
        let client = Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(network)?;
        Ok(Self {
            client,
            base_url: format!("{base}{}", api.prefix()),
            bearer,
        })
    }

    async fn call(&self, request: AsrRequest) -> Result<AsrReply, AsrError> {
        let mut builder = self
            .client
            .request(request.method, format!("{}{}", self.base_url, request.path))
            .header(AUTHORIZATION, self.bearer.clone())
            .timeout(request.timeout);
        if !request.query.is_empty() {
            builder = builder.query(&request.query);
        }
        for (name, value) in request.headers {
            builder = builder.header(name, value);
        }
        if let Some(AsrUpload {
            body,
            content_type,
            length,
            multipart,
        }) = request.upload
        {
            let body = request_body(body).await?;
            builder = match multipart {
                Some(multipart) => builder.multipart(form(multipart, body, content_type, length)?),
                None => builder
                    .header(CONTENT_TYPE, content_type)
                    .header(CONTENT_LENGTH, length)
                    .body(body),
            };
        }
        let response = builder.send().await.map_err(network)?;
        let status = response.status().as_u16();
        let retry_after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .map(Duration::from_secs);
        let body = response.bytes().await.map_err(network)?;
        Ok(AsrReply {
            status,
            body: body.to_vec(),
            retry_after,
        })
    }
}

/// multipart 表单：文件部分带长度（表单总长可算，服务端能先按上限拦截），其余是文本字段。
fn form(
    multipart: AsrMultipart,
    body: reqwest::Body,
    content_type: &'static str,
    length: u64,
) -> Result<Form, AsrError> {
    let part = Part::stream_with_length(body, length)
        .file_name(multipart.filename)
        .mime_str(content_type)
        .map_err(|error| AsrError::new(AsrErrorKind::Protocol, error.without_url().to_string()))?;
    let mut form = Form::new().part(multipart.file_field, part);
    for (name, value) in multipart.fields {
        form = form.text(name, value);
    }
    Ok(form)
}

/// 内存字节直接发；文件按块流式读，不整个读进内存。
async fn request_body(body: AsrBody) -> Result<reqwest::Body, AsrError> {
    match body {
        AsrBody::Bytes(bytes) => Ok(reqwest::Body::from(bytes)),
        AsrBody::File(path) => {
            let file = tokio::fs::File::open(&path).await.map_err(unreadable)?;
            let stream = futures_util::stream::try_unfold(file, |mut file| async move {
                let mut chunk = vec![0u8; UPLOAD_CHUNK_BYTES];
                let read = file.read(&mut chunk).await?;
                if read == 0 {
                    return Ok::<_, std::io::Error>(None);
                }
                chunk.truncate(read);
                Ok(Some((chunk, file)))
            });
            Ok(reqwest::Body::wrap_stream(stream))
        }
    }
}

/// 读不出本机文件。说明里只带系统错误，不带路径。
pub(crate) fn unreadable(error: std::io::Error) -> AsrError {
    AsrError::new(
        AsrErrorKind::FileUnreadable,
        format!("音频文件读取失败：{}", error.kind()),
    )
}

impl AsrTransport for ReqwestAsrTransport {
    fn send(&self, request: AsrRequest) -> BoxFuture<'_, Result<AsrReply, AsrError>> {
        Box::pin(self.call(request))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_requires_agent_backend_url() {
        let mut lease = CredentialLease::for_tests("https://ub.test");
        lease.agent_backend_url = String::new();
        assert_eq!(
            ReqwestAsrTransport::new(&lease)
                .err()
                .map(|error| error.kind),
            Some(AsrErrorKind::Unavailable)
        );
        lease.agent_backend_url = "https://dab.test/".into();
        let transport = ReqwestAsrTransport::new(&lease).unwrap();
        assert_eq!(
            transport.base_url,
            format!("https://dab.test{}", AsrApi::Dab.prefix())
        );
    }

    #[test]
    fn core_transport_uses_the_core_prefix() {
        let transport =
            ReqwestAsrTransport::for_api(AsrApi::Core, "http://127.0.0.1:4000", "t").unwrap();
        assert_eq!(transport.base_url, "http://127.0.0.1:4000/v1/asr");
    }

    #[test]
    fn unreadable_error_does_not_leak_paths() {
        let error = unreadable(std::io::Error::from(std::io::ErrorKind::NotFound));
        assert_eq!(error.kind, AsrErrorKind::FileUnreadable);
        assert!(!error.message.contains('\\') && !error.message.contains('/'));
    }
}
