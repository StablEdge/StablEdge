//! 旧 HTTP+SSE 传输（协议 2024-11-05，设计 §8.3.1 R2）的薄客户端，实现 rmcp 的 [`Transport`]：
//!
//! 1. GET 打开 `text/event-stream`（带配置的请求头）；
//! 2. 首个 `endpoint` 事件给出 POST 地址：相对 SSE URL 解析、必须同源、重新过出站档案
//!    （[`super::sse_endpoint`]）；
//! 3. 之后每条 JSON-RPC 消息 POST 到该地址，只看状态码；响应与通知从 SSE 的 `message` 事件回来。
//!
//! 读流在后台任务里，传输被关闭或丢弃时中止（流随之断开）；流断开后 `receive` 返回 `None`，
//! rmcp 按连接关闭处理。Client 与请求头与 Streamable HTTP 共用 [`super::http_client`]。
//! 错误文本不带 URL、响应体和请求头值。

use super::super::codes::McpResult;
use super::super::constants_sse::{
    SSE_CHANNEL_CAPACITY, SSE_EVENT_ENDPOINT, SSE_EVENT_MESSAGE, SSE_MEDIA_TYPE, SSE_POST_TIMEOUT,
    SSE_TRANSPORT_NAME,
};
use super::http_client::{build_client, header_map};
use super::http_errors::legacy_open_error;
use super::remote_plan::RemotePlan;
use super::sse_endpoint::{resolve_endpoint, EndpointRejection};
use super::sse_frame::{SseEvent, SseFrameTooLarge, SseParser};
use crate::security::outbound_mcp::McpOutboundRules;
use futures_util::future::{AbortHandle, Abortable};
use futures_util::StreamExt;
use reqwest013::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE};
use rmcp::model::{ClientJsonRpcMessage, ServerJsonRpcMessage};
use rmcp::transport::Transport;
use rmcp::RoleClient;
use std::borrow::Cow;
use std::future::Future;
use tokio::sync::{mpsc, oneshot};

/// Content-Type 里媒体类型与参数的分隔符。
const MEDIA_PARAM_SEPARATOR: char = ';';

/// 旧传输的失败；`Status` 只带状态码。
#[derive(Debug, thiserror::Error)]
pub enum LegacySseError {
    /// 请求本身失败（连接、TLS、超时、重定向被拒、解析被拒）；已去掉 URL。
    #[error("{0}")]
    Request(#[source] reqwest013::Error),
    #[error("server answered HTTP {0}")]
    Status(u16),
    #[error("server did not answer the event-stream GET with text/event-stream")]
    NotEventStream,
    #[error("{0}")]
    Endpoint(#[source] EndpointRejection),
    #[error("event stream closed before the endpoint event")]
    ClosedBeforeEndpoint,
    #[error("{0}")]
    Frame(#[source] SseFrameTooLarge),
}

fn request_error(error: reqwest013::Error) -> LegacySseError {
    LegacySseError::Request(error.without_url())
}

fn is_event_stream(value: Option<&HeaderValue>) -> bool {
    value
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(MEDIA_PARAM_SEPARATOR).next())
        .is_some_and(|media| media.trim().eq_ignore_ascii_case(SSE_MEDIA_TYPE))
}

/// 丢弃即中止读流任务（握手超时丢掉 future、传输被 drop 时都不留后台任务）。
struct ReaderGuard(AbortHandle);

impl Drop for ReaderGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub struct LegacySseTransport {
    client: reqwest013::Client,
    endpoint: url::Url,
    headers: HeaderMap,
    inbound: mpsc::Receiver<ServerJsonRpcMessage>,
    reader: ReaderGuard,
}

/// 后台读流：解析 SSE 帧，`endpoint` 交给 `connect`，`message` 送进 rmcp 接收端。
struct Pump {
    sse_url: url::Url,
    rules: McpOutboundRules,
    messages: mpsc::Sender<ServerJsonRpcMessage>,
    endpoint: Option<oneshot::Sender<Result<url::Url, LegacySseError>>>,
}

impl Pump {
    async fn run(mut self, response: reqwest013::Response) {
        let mut parser = SseParser::new();
        let mut stream = std::pin::pin!(response.bytes_stream());
        let failure = loop {
            let chunk = match stream.next().await {
                Some(Ok(chunk)) => chunk,
                Some(Err(error)) => break Some(request_error(error)),
                None => break None,
            };
            let events = match parser.feed(&chunk) {
                Ok(events) => events,
                Err(error) => break Some(LegacySseError::Frame(error)),
            };
            for event in events {
                if !self.handle(event).await {
                    return;
                }
            }
        };
        match self.endpoint.take() {
            Some(endpoint) => {
                let _ = endpoint.send(Err(failure.unwrap_or(LegacySseError::ClosedBeforeEndpoint)));
            }
            None => {
                if let Some(error) = failure {
                    tracing::debug!(%error, "legacy mcp event stream ended");
                }
            }
        }
    }

    /// 返回 false 时停止读流（endpoint 被拒，或 rmcp 接收端已关闭）。
    async fn handle(&mut self, event: SseEvent) -> bool {
        match event.event.as_str() {
            SSE_EVENT_ENDPOINT => {
                // 旧协议只发一次 endpoint；之后再来的不改 POST 地址。
                let Some(reply) = self.endpoint.take() else {
                    return true;
                };
                let result = resolve_endpoint(&self.sse_url, &event.data, &self.rules)
                    .map_err(LegacySseError::Endpoint);
                let accepted = result.is_ok();
                let _ = reply.send(result);
                accepted
            }
            SSE_EVENT_MESSAGE => match serde_json::from_str::<ServerJsonRpcMessage>(&event.data) {
                Ok(message) => self.messages.send(message).await.is_ok(),
                Err(_) => {
                    tracing::debug!("legacy mcp event is not a JSON-RPC message; skipped");
                    true
                }
            },
            _ => true,
        }
    }
}

/// 按计划连上旧传输：GET 事件流并等到 `endpoint`。总时长由调用方的启动超时包住。
pub async fn connect(plan: &RemotePlan) -> McpResult<LegacySseTransport> {
    let client = build_client(plan)?;
    let headers = header_map(plan)?;
    open(client, headers, plan)
        .await
        .map_err(|error| legacy_open_error(&error))
}

async fn open(
    client: reqwest013::Client,
    headers: HeaderMap,
    plan: &RemotePlan,
) -> Result<LegacySseTransport, LegacySseError> {
    let response = client
        .get(plan.url.clone())
        .headers(headers.clone())
        .header(ACCEPT, HeaderValue::from_static(SSE_MEDIA_TYPE))
        .send()
        .await
        .map_err(request_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(LegacySseError::Status(status.as_u16()));
    }
    if !is_event_stream(response.headers().get(CONTENT_TYPE)) {
        return Err(LegacySseError::NotEventStream);
    }
    let (messages, inbound) = mpsc::channel(SSE_CHANNEL_CAPACITY);
    let (reply, endpoint_rx) = oneshot::channel();
    let (abort, registration) = AbortHandle::new_pair();
    let reader = ReaderGuard(abort);
    let pump = Pump {
        sse_url: response.url().clone(),
        rules: McpOutboundRules::new(plan.allow_private_network),
        messages,
        endpoint: Some(reply),
    };
    crate::runtime::spawn_background(Abortable::new(pump.run(response), registration));
    let endpoint = endpoint_rx
        .await
        .unwrap_or(Err(LegacySseError::ClosedBeforeEndpoint))?;
    Ok(LegacySseTransport {
        client,
        endpoint,
        headers,
        inbound,
        reader,
    })
}

impl Transport<RoleClient> for LegacySseTransport {
    type Error = LegacySseError;

    fn name() -> Cow<'static, str> {
        SSE_TRANSPORT_NAME.into()
    }

    /// rmcp 并发执行发送（`service.rs` 把返回的 future 各自 spawn），所以这里只克隆请求、不借 self。
    fn send(
        &mut self,
        item: ClientJsonRpcMessage,
    ) -> impl Future<Output = Result<(), Self::Error>> + Send + 'static {
        let request = self
            .client
            .post(self.endpoint.clone())
            .headers(self.headers.clone())
            .timeout(SSE_POST_TIMEOUT)
            .json(&item);
        async move {
            let response = request.send().await.map_err(request_error)?;
            let status = response.status();
            if status.is_success() {
                Ok(())
            } else {
                Err(LegacySseError::Status(status.as_u16()))
            }
        }
    }

    async fn receive(&mut self) -> Option<ServerJsonRpcMessage> {
        self.inbound.recv().await
    }

    async fn close(&mut self) -> Result<(), Self::Error> {
        self.reader.0.abort();
        self.inbound.close();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_stream_content_type_check_ignores_case_and_params() {
        let ok = HeaderValue::from_static("Text/Event-Stream; charset=utf-8");
        assert!(is_event_stream(Some(&ok)));
        let json = HeaderValue::from_static("application/json");
        assert!(!is_event_stream(Some(&json)));
        assert!(!is_event_stream(None));
    }

    #[test]
    fn error_text_carries_only_the_status() {
        assert_eq!(
            LegacySseError::Status(404).to_string(),
            "server answered HTTP 404"
        );
        let endpoint = LegacySseError::Endpoint(EndpointRejection::CrossOrigin).to_string();
        assert!(endpoint.contains("different origin"));
    }
}
