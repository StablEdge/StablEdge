//! rmcp 客户端（§8.1–§8.3）：stdio 启动计划 / 远程 HTTP 计划（Streamable HTTP 与旧 HTTP+SSE）、
//! 连接、回调、stderr 环形缓冲、连接事件。

pub mod call;
pub mod client_cert;
pub mod connection;
pub mod events;
pub mod handler;
pub mod http;
pub mod http_client;
pub mod http_errors;
pub mod launch;
pub mod progress;
pub mod remote_plan;
pub mod search_path;
pub mod spawn;
pub mod sse_endpoint;
pub mod sse_frame;
pub mod sse_transport;
pub mod stderr;

pub use connection::Connection;
pub use events::EventLog;
pub use stderr::StderrRing;
