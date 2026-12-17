//! 管道上转发 sidecar 现有 HTTP 接口的方法 `http`（对齐稿 v0.1 §2.2 第一段「ASGI over pipe」）。
//! 真源在这里，经 `codegen_ipc` 生成 Python 的 `SIDECAR_PIPE_HTTP_*`。
//!
//! 请求 `params`：`{method, path, query, headers: [[名, 值], ...]}`；请求体（有的话）走附件二进制，
//! `req.blob = true`。sidecar 把它交给 FastAPI 的 ASGI 入口，53 个接口、校验、信封、状态码原样保留。
//! 回包和 `net.upstream` 同形：先一个 `chunk{status, headers}`，然后若干二进制块（响应体原样字节，
//! SSE 每段一块或多块），最后 `end`。应用在发响应头之前就失败时回带 `err` 的 `res`。
//!
//! 超时由调用方按 `deadline_ms` 给（和原来 reqwest 按请求设超时一致）；不给时用
//! [`limits::MAX_CALL_MS`]，只为兜住忘了收尾的调用，SSE 长流靠调用方的空闲超时和 `cancel` 收。

/// 方法名。
pub mod methods {
    pub const HTTP: &str = "http";

    pub const ALL: &[(&str, &str)] = &[("HTTP", HTTP)];
}

/// `params` 和回包首块的字段名，生成到 Python 是 `SIDECAR_PIPE_HTTP_<名>`。
pub mod fields {
    /// HTTP 方法（大写）。
    pub const METHOD: &str = "method";
    /// 以 `/` 开头、百分号编码过的路径（和 HTTP 报文里的一样），不含查询串。
    pub const PATH: &str = "path";
    /// 查询串原文（不含 `?`），没有时为空串。
    pub const QUERY: &str = "query";
    /// 请求头、响应头：`[[名, 值], ...]`，保留重复头和顺序。
    pub const HEADERS: &str = "headers";
    /// 回包首块：状态码。
    pub const STATUS: &str = "status";
    /// 宿主自己发的请求为 `true`；替前端代发（`sidecar_json_request` 等）的不带。
    /// sidecar 的「仅宿主内部可调」接口（原 S、I 级）只认它，默认拒。
    pub const INTERNAL: &str = "internal";

    pub const ALL: &[(&str, &str)] = &[
        ("METHOD", METHOD),
        ("PATH", PATH),
        ("QUERY", QUERY),
        ("HEADERS", HEADERS),
        ("STATUS", STATUS),
        ("INTERNAL", INTERNAL),
    ];
}

pub mod limits {
    /// sidecar 登记 `http` 方法用的超时上限（24 小时）。
    pub const MAX_CALL_MS: u64 = 24 * 60 * 60 * 1000;
}

/// codegen 枚举源：数值常量，生成 `SIDECAR_PIPE_<名>: Final[int]`。
pub const NUMBERS: &[(&str, u64)] = &[("HTTP_MAX_CALL_MS", limits::MAX_CALL_MS)];
