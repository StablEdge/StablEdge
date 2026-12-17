//! 本地 MCP 接入（任务十七 P1，设计 `docs/mode/本地MCP接入-完整设计.md` 第六～十六节）。
//!
//! 宿主是子进程、密钥、工具目录的唯一持有者：
//! - [`config`]：`mcp_server` 等 6 张表的读写、导入解析、变量插值、启动指纹；
//! - [`secrets`]：钥匙串（`CredentialKind::Mcp`），只写不读；
//! - [`trust`] / [`snapshot`]：信任记录与工具定义快照；
//! - [`policy`] / [`rules`] / [`approval`]：企业策略执行点、审批规则判定、一次性审批票据；
//! - [`client`]：rmcp stdio / Streamable HTTP 连接（双代协议 `ClientLifecycleMode::Auto`）、stderr 环形缓冲；
//! - [`service`]：生命周期（按需启动、空闲停止、退避、容量）与调用链路；
//! - [`catalog`]：网关 index / search / describe 的工具目录；
//! - [`install`]：Agent 两段式安装本地 MCP（preview → 安装审批卡 → commit，写入后停用）。
//!
//! - [`oauth`]：远程 MCP 的通用 OAuth 2.1（发现、动态注册、PKCE、本机回调、单飞刷新），令牌只在宿主钥匙串。
//!
//! 远程支持 Streamable HTTP / 旧 HTTP+SSE（静态请求头 / Bearer / OAuth 2.1）；不做 `.mcp.json` 项目文件、
//! 沙盒档、resources / prompts。

pub mod approval;
pub mod audit;
pub mod catalog;
pub mod catalog_identity;
pub mod catalog_query;
pub mod client;
pub mod codes;
pub mod config;
pub mod constants;
pub mod constants_approval;
pub mod constants_client_cert;
pub mod constants_credentials;
pub mod constants_launch;
pub mod constants_oauth;
pub mod constants_remote;
pub mod constants_sse;
pub mod constants_text;
pub mod danger;
pub mod danger_remote;
pub mod events;
#[cfg(test)]
mod gateway_index_contract_tests;
pub mod gateway_types;
pub mod install;
pub mod naming;
pub mod oauth;
pub mod policy;
pub mod result;
pub mod rules;
pub mod rules_eval;
pub mod schema_check;
pub mod secrets;
pub mod service;
mod service_admin;
#[cfg(all(test, windows))]
mod service_admin_publish_tests;
mod service_admin_tools;
mod service_call;
mod service_call_decision;
mod service_call_safety;
mod service_credentials;
mod service_exec;
mod service_lifecycle;
mod service_list;
mod service_oauth;
mod service_oauth_flow;
mod service_oauth_refresh;
mod service_oauth_token;
mod service_prepare;
mod service_runtime;
mod service_start;
mod service_sync;
mod service_view;
mod service_view_tools;
#[cfg(all(test, windows))]
mod smoke_http_support;
#[cfg(all(test, windows))]
mod smoke_http_tests;
#[cfg(all(test, windows))]
mod smoke_mtls_tests;
#[cfg(all(test, windows))]
mod smoke_sse_tests;
#[cfg(all(test, windows))]
mod smoke_support;
#[cfg(all(test, windows))]
mod smoke_tests;
pub mod snapshot;
#[cfg(test)]
pub(crate) mod test_pki;
pub mod text_clean;
pub mod trust;
pub mod types;
pub mod types_credentials;
pub mod types_oauth;

pub use service::McpService;

/// 当前毫秒时间戳；集中一处便于测试替换语义。
pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// SHA-256 十六进制。
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
