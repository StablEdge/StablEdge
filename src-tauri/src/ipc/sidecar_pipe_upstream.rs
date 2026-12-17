//! 出口中继 `net.upstream` 的跨进程契约（对齐稿 v0.1 §3.4；0.4.7 第一段）。
//!
//! 请求 `params`：`{method, url, headers: [[名, 值], ...], auth?: {key_ref, auth_style},
//! connect_timeout_ms?, read_timeout_ms?}`；请求体（有的话）走附件二进制，`req.blob = true`。
//! 回包：先一个 `chunk{status, headers}`，然后若干二进制块（上游原样字节），最后 `end`。
//! 中途失败是一个带 `err` 的 `res`。
//!
//! 超时分两段，都可省略（用下面的默认值），超过上限按上限算：
//! - `connect_timeout_ms`：DNS 加建连；
//! - `read_timeout_ms`：等响应头，以及之后两块字节之间的最长空闲。整次请求不设总时限
//!   （长流式回答可以跑很久），要总时限就用帧的 `deadline_ms`。

/// `params` 和回包首块的字段名。值和管道帧字段可能同名（如 `method`），所以单独成表，
/// 生成到 Python 是 `SIDECAR_PIPE_UPSTREAM_<名>`。
pub mod fields {
    /// HTTP 方法（大写）。
    pub const METHOD: &str = "method";
    pub const URL: &str = "url";
    /// 请求头、响应头：`[[名, 值], ...]`，保留重复头和顺序。
    pub const HEADERS: &str = "headers";
    pub const AUTH: &str = "auth";
    pub const KEY_REF: &str = "key_ref";
    pub const AUTH_STYLE: &str = "auth_style";
    pub const CONNECT_TIMEOUT_MS: &str = "connect_timeout_ms";
    pub const READ_TIMEOUT_MS: &str = "read_timeout_ms";
    /// 回包首块：上游状态码。
    pub const STATUS: &str = "status";

    pub const ALL: &[(&str, &str)] = &[
        ("METHOD", METHOD),
        ("URL", URL),
        ("HEADERS", HEADERS),
        ("AUTH", AUTH),
        ("KEY_REF", KEY_REF),
        ("AUTH_STYLE", AUTH_STYLE),
        ("CONNECT_TIMEOUT_MS", CONNECT_TIMEOUT_MS),
        ("READ_TIMEOUT_MS", READ_TIMEOUT_MS),
        ("STATUS", STATUS),
    ];
}

/// 超时默认值和上限、请求体上限。
pub mod limits {
    pub const DEFAULT_CONNECT_TIMEOUT_MS: u64 = 15_000;
    pub const DEFAULT_READ_TIMEOUT_MS: u64 = 300_000;
    /// 两段超时各自的上限（1 小时）。
    pub const MAX_TIMEOUT_MS: u64 = 3_600_000;
    /// 请求体上限 64 MiB（带图的多模态请求也够）。宿主收齐再发，带 Content-Length。
    pub const MAX_REQUEST_BODY_BYTES: u64 = 64 * 1024 * 1024;
}

/// codegen 枚举源：数值常量，生成 `SIDECAR_PIPE_UPSTREAM_<名>: Final[int]`。
pub const NUMBERS: &[(&str, u64)] = &[
    (
        "UPSTREAM_DEFAULT_CONNECT_TIMEOUT_MS",
        limits::DEFAULT_CONNECT_TIMEOUT_MS,
    ),
    (
        "UPSTREAM_DEFAULT_READ_TIMEOUT_MS",
        limits::DEFAULT_READ_TIMEOUT_MS,
    ),
    ("UPSTREAM_MAX_TIMEOUT_MS", limits::MAX_TIMEOUT_MS),
    (
        "UPSTREAM_MAX_REQUEST_BODY_BYTES",
        limits::MAX_REQUEST_BODY_BYTES,
    ),
];
