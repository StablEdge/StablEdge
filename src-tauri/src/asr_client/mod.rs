//! 宿主的语音转写客户端（公共模块）：输入框听写与 Agent 转写音视频共用。团队版连 DAB，
//! Me 经 sidecar 管道交给 MH 组件（`me.audio.transcribe`，路径沿用 `/v1/asr/*` 那套，
//! multipart 元数据、用量归属头照旧，路由差异集中在 `api`）。
//!
//! - 契约：DAB `/api/v1/desktop-agent/asr`（`docs/api/desktop-asr.md`，DAB 仓库），Bearer 用当前
//!   登录的租约；协议字符串集中在 [`wire`]。
//! - 上传的是音频原文（不是 multipart），扩展名决定格式；文件流式上传，不整个读进内存。
//! - 选模型只看能力声明里的 `modes` / `features`，代码里不写具体供应商或模型名。
//! - 日志只记字节数、模式和阶段；不记 URL、本机路径、文件名、音频内容或 token。
//! - 错误按 [`AsrErrorKind`] 分支，稳定码见 [`codes`]。

mod api;
mod cancel;
mod client;
pub mod codes;
pub mod constants;
mod error_body;
mod errors;
mod features;
mod flow;
mod parse;
#[cfg(feature = "me")]
mod pipe_transport;
mod request_parts;
mod transport;
mod types;
mod wire;

// 只转出调用方真正用到的名字（未用的转出在 clippy -D warnings 下会报错）；其余类型仍可经
// 公开方法的签名拿到，需要按名字引用时再在这里补。
pub use cancel::AsrCancel;
pub use client::AsrClient;
#[cfg(test)]
pub(crate) use client::AsrTiming;
pub use errors::{AsrError, AsrErrorKind};
pub use features::AsrFeatures;
pub use transport::AsrTransport;
#[cfg(test)]
pub(crate) use transport::{AsrReply, AsrRequest};
pub use types::{
    AsrBody, AsrCapability, AsrMode, AsrModelInfo, AsrOutcome, AsrPhase, AsrResult, AsrSubmit,
    AsrUnavailableReason,
};

/// 测试用：按真实 JSON 结构解析能力声明（别的模块的测试不必经脚本化传输层）。
#[cfg(test)]
pub(crate) fn parse_capability_for_tests(body: &[u8]) -> AsrCapability {
    parse::capability(body).expect("capability body")
}
