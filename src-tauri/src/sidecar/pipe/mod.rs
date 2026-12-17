//! 宿主 ↔ sidecar 私有管道（对齐稿 v0.1 §1、§4；0.4.7 管道化第一段，协议常量见
//! `ipc::sidecar_pipe`、`ipc::sidecar_pipe_session`、`ipc::sidecar_pipe_codes`）。
//!
//! - [`frame`]、[`wire`]：分帧与消息形状。
//! - [`conn`]、[`dispatch`]：一条连接，两端对称；单写任务 + 控制帧优先、按 id 奇偶分流、关一次全清。
//! - [`calls`]、[`incoming`]、[`flow`]：本端发起的调用、对端发起的调用、窗口和 `credit`。
//! - [`handlers`]：宿主侧方法表 `PipeHandlers`（sidecar 调宿主，如 `net.upstream`，
//!   中继本身在 `sidecar::upstream::relay`）。
//! - [`rpc`]：宿主调 sidecar 的句柄 [`rpc::SidecarRpc`]，绑定代际。
//! - [`http`]：经管道调 sidecar 现有 HTTP 接口（ASGI over pipe）。
//! - [`session`]：`hello`/`ready` 握手、心跳看护。
//! - [`lifecycle`]：生命周期订阅和当前句柄。
//!
//! `SidecarManager` spawn 时把 stdio 接到这里握手；宿主各处经 `crate::sidecar::client` 发请求。

pub(crate) mod calls;
pub(crate) mod conn;
mod dispatch;
pub(crate) mod flow;
pub(crate) mod frame;
pub(crate) mod handlers;
pub(crate) mod http;
pub(crate) mod incoming;
pub(crate) mod lifecycle;
pub(crate) mod rpc;
pub(crate) mod session;
pub(crate) mod wire;

/// 单测夹具：扮演 sidecar 的 `http` 方法（各处原来的回环假 sidecar 改用它）。
#[cfg(test)]
pub(crate) mod fake_http;
#[cfg(test)]
#[path = "frame_tests.rs"]
mod frame_tests;
#[cfg(test)]
#[path = "http_tests.rs"]
mod http_tests;
#[cfg(test)]
#[path = "pipe_tests.rs"]
mod pipe_tests;
#[cfg(test)]
#[path = "session_tests.rs"]
mod session_tests;
#[cfg(test)]
#[path = "smoke_tests.rs"]
mod smoke_tests;
/// 管道单测夹具（出口中继的单测也用）。
#[cfg(test)]
#[path = "test_support.rs"]
pub(crate) mod test_support;
