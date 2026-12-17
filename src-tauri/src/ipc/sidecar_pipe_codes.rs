//! 私有管道与出口中继 `net.upstream` 的错误码（对齐稿 v0.1 §1.3、§3.4；登记见 `docs/error-codes.md` §103）。
//!
//! 管道 `res.err.code` 用这些值，跨进程契约：宿主、sidecar（Python 生成 `SIDECAR_PIPE_ERROR_*`）、
//! 前端（TS `SIDECAR_PIPE_ERROR`，错误条按码分流）三端一致。重命名属于 wire 变更。

/// 传输层：请求方发了 `cancel`。
pub const CANCELLED: &str = "PIPE_CANCELLED";
/// 传输层：到 deadline 或流空闲超时。
pub const TIMEOUT: &str = "PIPE_TIMEOUT";
/// 传输层：帧格式不对、超长、seq 跳号等；收到即断开并重启 sidecar。
pub const PROTOCOL_ERROR: &str = "PIPE_PROTOCOL_ERROR";
/// 传输层：对端已退出或管道已断。
pub const PEER_GONE: &str = "PIPE_PEER_GONE";
/// 传输层：对端没注册这个方法。
pub const METHOD_NOT_FOUND: &str = "PIPE_METHOD_NOT_FOUND";
/// 被调方处理时出了没归类的异常（详情只进被调方日志，不带堆栈过管道）。
pub const INTERNAL: &str = "PIPE_INTERNAL";

/// 握手：spawn 后超时没等到 `hello`。
pub const HELLO_TIMEOUT: &str = "SIDECAR_HELLO_TIMEOUT";
/// 握手：`hello` 之后超时没等到 `ready`。
pub const READY_TIMEOUT: &str = "SIDECAR_READY_TIMEOUT";
/// 握手：两端协议版本不等，不重试。
pub const PROTOCOL_MISMATCH: &str = "SIDECAR_PROTOCOL_MISMATCH";
/// 组件 start 超时：`ready` 里先报这个，跑完再发 `component.ready`。
pub const COMPONENT_START_TIMEOUT: &str = "COMPONENT_START_TIMEOUT";

/// 出口：带了 `auth`，但宿主没装代填实现（团队版），或鉴权描述查不到、Key 取不到。
pub const UPSTREAM_AUTH_UNAVAILABLE: &str = "UPSTREAM_AUTH_UNAVAILABLE";
/// 出口：鉴权方式是组件自签，宿主不代填。
pub const UPSTREAM_AUTH_SELF_SIGNED: &str = "UPSTREAM_AUTH_SELF_SIGNED";
/// 出口：目标 origin 不在信任表里（Me 代填层给；带 origin，界面弹确认卡片）。
pub const ORIGIN_NOT_TRUSTED: &str = "ORIGIN_NOT_TRUSTED";
/// 出口：URL 无法解析，或带用户名密码，或不是 http(s)。
pub const UPSTREAM_URL_INVALID: &str = "UPSTREAM_URL_INVALID";
/// 出口：PublicHttpsOnly 范围下用了 http。
pub const UPSTREAM_SCHEME_NOT_ALLOWED: &str = "UPSTREAM_SCHEME_NOT_ALLOWED";
/// 出口：PublicHttpsOnly 范围下地址（字面量或解析结果）落在回环、私网（带 origin）。
pub const UPSTREAM_PRIVATE_ADDRESS: &str = "UPSTREAM_PRIVATE_ADDRESS";
/// 出口：TrustedLocal 范围下地址落在公网（带 origin）。
pub const UPSTREAM_PUBLIC_ADDRESS: &str = "UPSTREAM_PUBLIC_ADDRESS";
/// 出口：链路本地、云元数据、未指定、广播、组播地址，任何范围都拒（带 origin）。
pub const UPSTREAM_BLOCKED_ADDRESS: &str = "UPSTREAM_BLOCKED_ADDRESS";

/// 出口：`params` 不合规（方法、头名头值、超时类型不对，或请求体超过上限）。
pub const UPSTREAM_REQUEST_INVALID: &str = "UPSTREAM_REQUEST_INVALID";
/// 出口：DNS、建连、TLS 或发送请求失败，还没拿到响应头（可重试）。
pub const UPSTREAM_CONNECT_FAILED: &str = "UPSTREAM_CONNECT_FAILED";
/// 出口：拿到响应头以后读响应体失败（可重试）。
pub const UPSTREAM_READ_FAILED: &str = "UPSTREAM_READ_FAILED";

/// codegen 枚举源：生成 `SIDECAR_PIPE_ERROR_<名>`。
pub const ALL: &[(&str, &str)] = &[
    ("CANCELLED", CANCELLED),
    ("TIMEOUT", TIMEOUT),
    ("PROTOCOL_ERROR", PROTOCOL_ERROR),
    ("PEER_GONE", PEER_GONE),
    ("METHOD_NOT_FOUND", METHOD_NOT_FOUND),
    ("INTERNAL", INTERNAL),
    ("HELLO_TIMEOUT", HELLO_TIMEOUT),
    ("READY_TIMEOUT", READY_TIMEOUT),
    ("PROTOCOL_MISMATCH", PROTOCOL_MISMATCH),
    ("COMPONENT_START_TIMEOUT", COMPONENT_START_TIMEOUT),
    ("UPSTREAM_AUTH_UNAVAILABLE", UPSTREAM_AUTH_UNAVAILABLE),
    ("UPSTREAM_AUTH_SELF_SIGNED", UPSTREAM_AUTH_SELF_SIGNED),
    ("ORIGIN_NOT_TRUSTED", ORIGIN_NOT_TRUSTED),
    ("UPSTREAM_URL_INVALID", UPSTREAM_URL_INVALID),
    ("UPSTREAM_SCHEME_NOT_ALLOWED", UPSTREAM_SCHEME_NOT_ALLOWED),
    ("UPSTREAM_PRIVATE_ADDRESS", UPSTREAM_PRIVATE_ADDRESS),
    ("UPSTREAM_PUBLIC_ADDRESS", UPSTREAM_PUBLIC_ADDRESS),
    ("UPSTREAM_BLOCKED_ADDRESS", UPSTREAM_BLOCKED_ADDRESS),
    ("UPSTREAM_REQUEST_INVALID", UPSTREAM_REQUEST_INVALID),
    ("UPSTREAM_CONNECT_FAILED", UPSTREAM_CONNECT_FAILED),
    ("UPSTREAM_READ_FAILED", UPSTREAM_READ_FAILED),
];
