//! 宿主 ↔ sidecar 私有管道的跨进程协议常量（对齐稿 v0.1 §1、§3.4；0.4.7 第一段）。
//!
//! 传输是宿主 `Stdio::piped()` 建的匿名管道。每帧：`u32` 大端长度 + `u8` 帧类型 + 载荷，长度只算
//! 帧类型之后的载荷。两端的值必须一致，真源在这里，经 `codegen_ipc` 生成 Python 的 `SIDECAR_PIPE_*`；
//! 前端不碰管道，不生成 TS（错误码另见 [`super::sidecar_pipe_codes`]）。

/// 帧格式。
pub mod frame {
    /// 长度头字节数（`u32` 大端）。
    pub const LEN_PREFIX_BYTES: u64 = 4;
    /// 帧类型：JSON（UTF-8）。
    pub const TYPE_JSON: u64 = 0x01;
    /// 帧类型：二进制块。载荷 = 8 字节请求 id（大端）+ 4 字节 seq（大端）+ 原始字节。
    pub const TYPE_BINARY: u64 = 0x02;
    /// 二进制块头里请求 id 的字节数。
    pub const BINARY_ID_BYTES: u64 = 8;
    /// 二进制块头里 seq 的字节数。
    pub const BINARY_SEQ_BYTES: u64 = 4;
    /// 单帧载荷上限 8 MiB。读端收到超限长度头直接判协议错误并断开，不分配内存。
    pub const MAX_PAYLOAD_BYTES: u64 = 8 * 1024 * 1024;
}

/// 流控、心跳。
pub mod flow {
    /// 每个流的初始窗口（帧数）；接收方每消费一半回一个 `credit`。
    pub const STREAM_WINDOW_FRAMES: u64 = 32;
    /// 大载荷分块的块大小。
    pub const BINARY_CHUNK_BYTES: u64 = 256 * 1024;
    /// 每端写队列容量（帧数）；满了生产方等待，不丢帧。控制帧走优先通道，不占这里。
    pub const WRITE_QUEUE_FRAMES: u64 = 256;
    /// 宿主发 `ping` 的间隔。
    pub const HEARTBEAT_INTERVAL_MS: u64 = 10_000;
    /// 连续这么多次没收到 `pong` 判 sidecar 卡死，走崩溃重启流程。
    pub const HEARTBEAT_MAX_MISSES: u64 = 3;
    /// 请求 id 奇偶：宿主发起的用偶数，sidecar 发起的用奇数（u64 单调递增，不复用）。
    pub const HOST_ID_PARITY: u64 = 0;
    pub const SIDECAR_ID_PARITY: u64 = 1;
}

/// JSON 帧的 `kind`。
pub mod kinds {
    pub const REQ: &str = "req";
    pub const RES: &str = "res";
    pub const CHUNK: &str = "chunk";
    pub const END: &str = "end";
    pub const CANCEL: &str = "cancel";
    pub const CREDIT: &str = "credit";
    pub const NOTE: &str = "note";
    pub const HELLO: &str = "hello";
    pub const READY: &str = "ready";

    pub const ALL: &[(&str, &str)] = &[
        ("REQ", REQ),
        ("RES", RES),
        ("CHUNK", CHUNK),
        ("END", END),
        ("CANCEL", CANCEL),
        ("CREDIT", CREDIT),
        ("NOTE", NOTE),
        ("HELLO", HELLO),
        ("READY", READY),
    ];
}

/// JSON 帧的字段名。`err` 的形状是 `{code, message, detail?}`，拒绝类的 origin 放在 `detail.origin`。
pub mod fields {
    pub const KIND: &str = "kind";
    pub const ID: &str = "id";
    pub const METHOD: &str = "method";
    pub const PARAMS: &str = "params";
    pub const META: &str = "meta";
    pub const DEADLINE_MS: &str = "deadline_ms";
    pub const OK: &str = "ok";
    pub const ERR: &str = "err";
    pub const SEQ: &str = "seq";
    pub const DATA: &str = "data";
    pub const N: &str = "n";
    pub const CODE: &str = "code";
    pub const MESSAGE: &str = "message";
    pub const DETAIL: &str = "detail";
    pub const ORIGIN: &str = "origin";
    pub const COMPONENTS: &str = "components";

    pub const ALL: &[(&str, &str)] = &[
        ("KIND", KIND),
        ("ID", ID),
        ("METHOD", METHOD),
        ("PARAMS", PARAMS),
        ("META", META),
        ("DEADLINE_MS", DEADLINE_MS),
        ("OK", OK),
        ("ERR", ERR),
        ("SEQ", SEQ),
        ("DATA", DATA),
        ("N", N),
        ("CODE", CODE),
        ("MESSAGE", MESSAGE),
        ("DETAIL", DETAIL),
        ("ORIGIN", ORIGIN),
        ("COMPONENTS", COMPONENTS),
    ];
}

/// 管道自带的方法和通知名（业务方法登记在各自的注册表里）。
pub mod methods {
    /// 心跳：宿主发 `note{method: ping}`，sidecar 回 `note{method: pong}`。
    pub const PING: &str = "ping";
    pub const PONG: &str = "pong";
    /// sidecar 发起、宿主执行的出站 HTTP 中继（§3.4）。
    pub const NET_UPSTREAM: &str = "net.upstream";

    pub const ALL: &[(&str, &str)] = &[
        ("PING", PING),
        ("PONG", PONG),
        ("NET_UPSTREAM", NET_UPSTREAM),
    ];
}

/// codegen 枚举源：数值常量，生成 `SIDECAR_PIPE_<名>: Final[int]`。
pub const NUMBERS: &[(&str, u64)] = &[
    ("LEN_PREFIX_BYTES", frame::LEN_PREFIX_BYTES),
    ("FRAME_TYPE_JSON", frame::TYPE_JSON),
    ("FRAME_TYPE_BINARY", frame::TYPE_BINARY),
    ("BINARY_ID_BYTES", frame::BINARY_ID_BYTES),
    ("BINARY_SEQ_BYTES", frame::BINARY_SEQ_BYTES),
    ("MAX_PAYLOAD_BYTES", frame::MAX_PAYLOAD_BYTES),
    ("STREAM_WINDOW_FRAMES", flow::STREAM_WINDOW_FRAMES),
    ("BINARY_CHUNK_BYTES", flow::BINARY_CHUNK_BYTES),
    ("WRITE_QUEUE_FRAMES", flow::WRITE_QUEUE_FRAMES),
    ("HEARTBEAT_INTERVAL_MS", flow::HEARTBEAT_INTERVAL_MS),
    ("HEARTBEAT_MAX_MISSES", flow::HEARTBEAT_MAX_MISSES),
    ("HOST_ID_PARITY", flow::HOST_ID_PARITY),
    ("SIDECAR_ID_PARITY", flow::SIDECAR_ID_PARITY),
];

#[cfg(test)]
#[path = "sidecar_pipe_tests.rs"]
mod tests;
