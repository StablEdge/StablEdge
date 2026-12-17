//! 旧 HTTP+SSE 传输（协议 2024-11-05，设计 §8.3.1 R2）的事件名、媒体类型、上限与时长。

use std::time::Duration;

/// SSE 事件缺省名（WHATWG：没有 `event:` 字段时）。
pub const SSE_DEFAULT_EVENT: &str = "message";
/// 服务器告知 POST 地址的事件。
pub const SSE_EVENT_ENDPOINT: &str = "endpoint";
/// 携带 JSON-RPC 消息的事件。
pub const SSE_EVENT_MESSAGE: &str = "message";
/// GET 的 Accept 与响应 Content-Type 的媒体类型（比较时忽略大小写与参数）。
pub const SSE_MEDIA_TYPE: &str = "text/event-stream";
/// 单个事件的字节上限：工具结果可能较大，但不许无限增长。
pub const SSE_EVENT_MAX_BYTES: usize = 8 * 1024 * 1024;
/// 读流任务到 rmcp 接收端的消息缓冲条数。
pub const SSE_CHANNEL_CAPACITY: usize = 64;
/// 单个 POST（只等服务器接收，结果从 SSE 回来）的总时长上限。
pub const SSE_POST_TIMEOUT: Duration = Duration::from_secs(30);
/// rmcp 传输名（进 `DynamicTransportError`）。
pub const SSE_TRANSPORT_NAME: &str = "legacy-http-sse";
