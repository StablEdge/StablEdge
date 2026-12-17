//! 远程 MCP（Streamable HTTP，设计 §8.3）的时长、上限与字符串常量。
//!
//! 出站放宽开关在共用的 [`crate::security::outbound_mcp`]，不在这里重复。

use super::constants::TOOL_TIMEOUT_MAX_SEC;
use std::time::Duration;

/// TCP + TLS 建连超时。
pub const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// 单个 HTTP 请求的读空闲超时：两次收到数据之间最多等这么久。
/// 不设整请求总时长：SSE 响应会持续整个工具调用（上限 600s，由 call.rs 管）。
pub const REMOTE_READ_TIMEOUT: Duration =
    Duration::from_secs(TOOL_TIMEOUT_MAX_SEC as u64 + REMOTE_READ_TIMEOUT_MARGIN_SEC);
const REMOTE_READ_TIMEOUT_MARGIN_SEC: u64 = 30;
/// 取消通知 / 回复类 POST 的超时（rmcp 默认同值，这里显式写出）。
pub const REMOTE_CONTROL_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// 同一连接上同时在途的普通 POST 上限（rmcp 默认同值）。
pub const REMOTE_MAX_CONCURRENT_REQUESTS: usize = 16;

/// 请求头密钥的对外键名前缀：`header:<小写头名>`（界面、引用、命令参数都用它）。
pub const HEADER_SECRET_NAMESPACE: &str = "header:";
/// 钥匙串里的 slot 前缀。凭据定位器的组件不许含 `:`，所以落库时换成 `.`；
/// 环境变量 slot 只含大写字母、数字、`_`，不可能以小写 `header.` 开头，两类不会撞名。
pub const HEADER_SECRET_SLOT_PREFIX: &str = "header.";
/// 请求头名长度上限。
pub const HEADER_NAME_MAX_LEN: usize = 128;
/// 不允许用户覆盖的请求头（传输自己管理，或会破坏 HTTP 语义）。小写比较。
pub const RESERVED_HEADER_NAMES: &[&str] = &[
    "accept",
    "content-type",
    "content-length",
    "transfer-encoding",
    "connection",
    "host",
    "mcp-session-id",
    "mcp-protocol-version",
    "last-event-id",
];

/// SE 扩展字段（导入 `"stabledge": {...}` 子对象里的键）。
pub const SE_FIELD_NO_SYSTEM_PROXY: &str = "noSystemProxy";
pub const SE_FIELD_ALLOW_PRIVATE_NETWORK: &str = "allowPrivateNetwork";

/// rmcp reqwest 后端在非 2xx 时的错误文本前缀（`HTTP {status}: {body}`）。
pub const HTTP_STATUS_TEXT_PREFIX: &str = "HTTP ";
/// 旧 HTTP+SSE 服务器对 Streamable HTTP POST 的典型回应。
pub const LEGACY_SSE_STATUSES: &[u16] = &[400, 404, 405];
pub const HTTP_STATUS_UNAUTHORIZED: u16 = 401;
pub const HTTP_STATUS_FORBIDDEN: u16 = 403;
/// URL 查询参数值进打码器时的占位名。
pub const URL_QUERY_MASK_NAME: &str = "URL_QUERY";

/// 远程确认卡的危险项（§10.2）。
pub const DANGER_REMOTE_HTTP_LOOPBACK: &str = "remote_http_loopback";
pub const DANGER_REMOTE_PRIVATE_NETWORK: &str = "remote_private_network";
pub const DANGER_REMOTE_NON_443: &str = "remote_non_443_port";
pub const DANGER_REMOTE_NO_PROXY: &str = "remote_no_system_proxy";
pub const DANGER_REMOTE_URL_QUERY: &str = "remote_url_query";
/// 未关闭系统代理：目标域名由代理解析，宿主的 DNS 过滤层不生效（§8.3.1）。
pub const DANGER_REMOTE_PROXY_DNS: &str = "remote_proxy_dns_unfiltered";

/// 远程确认卡固定警示文案的 i18n 键。
pub const TRUST_WARNING_KEY_REMOTE: &str = "mcp.trust.warning.remote";
