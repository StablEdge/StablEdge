//! 宿主 ↔ sidecar 私有管道的握手、组件就绪与请求附带二进制的常量（对齐稿 v0.1 §1.3、§4.2；
//! 组件机制见与 Me 的约定第 3 条）。真源在这里，经 `codegen_ipc` 生成 Python 的
//! `SIDECAR_PIPE_*`；帧与流控见 [`super::sidecar_pipe`]。
//!
//! - sidecar 在重型 import 之前发 `hello{protocol_version, pid, sidecar_version, features}`，宿主等
//!   [`timing::HELLO_TIMEOUT_MS`]；版本不等直接报错不重试。
//! - 重型 import、组件 start 跑完后发 `ready{components}`，宿主等 [`timing::READY_TIMEOUT_MS`]。
//!   `hello` 之后、`ready` 之前到的请求 sidecar 先排队。
//! - 组件 start 超过 [`timing::COMPONENT_START_TIMEOUT_MS`] 不挡 `ready`，先报失败，跑完再发
//!   `note{method: component.ready, params: {name, report}}`。
//! - 请求带附件二进制时 `req` 里 `blob: true`，随后是该 id 的 `0x02` 帧，以 `end` 收尾；
//!   和回包共用 `seq` 计数规则、共用 `credit` 窗口。哪个方向由 id 奇偶判断。

/// 协议版本。改动帧、`kind`、字段语义时 +1；两端不等时握手失败（只会在开发时混用新旧构建）。
pub const PROTOCOL_VERSION: u64 = 1;

/// 握手各段超时。
pub mod timing {
    /// spawn 后等 `hello`（沿用原来等端口行的 30 s）。
    pub const HELLO_TIMEOUT_MS: u64 = 30_000;
    /// `hello` 之后等 `ready`（沿用原来 `/health` 轮询的约 10 s 预算）。
    pub const READY_TIMEOUT_MS: u64 = 10_000;
    /// 单个组件 start 的超时；超时不挡 `ready`。
    pub const COMPONENT_START_TIMEOUT_MS: u64 = 5_000;
}

/// 握手与组件报告的字段名（帧通用字段见 `sidecar_pipe::fields`）。
pub mod fields {
    pub const PROTOCOL_VERSION: &str = "protocol_version";
    pub const PID: &str = "pid";
    pub const SIDECAR_VERSION: &str = "sidecar_version";
    pub const FEATURES: &str = "features";
    /// `req` 带附件二进制的标记。
    pub const BLOB: &str = "blob";
    pub const NAME: &str = "name";
    pub const REPORT: &str = "report";
    /// 组件报告：`{ok: true, version}` 或 `{ok: false, code, message}`。
    pub const VERSION: &str = "version";

    pub const ALL: &[(&str, &str)] = &[
        ("PROTOCOL_VERSION", PROTOCOL_VERSION),
        ("PID", PID),
        ("SIDECAR_VERSION", SIDECAR_VERSION),
        ("FEATURES", FEATURES),
        ("BLOB", BLOB),
        ("NAME", NAME),
        ("REPORT", REPORT),
        ("VERSION", VERSION),
    ];
}

/// 握手相关的通知名。
pub mod methods {
    /// 组件 start 超时后跑完，sidecar 补发的通知。
    pub const COMPONENT_READY: &str = "component.ready";
    /// 宿主要 sidecar 退出（§4.2 第 5 条）：sidecar 限时清理后退出，宿主等不到再 kill。
    /// 宿主关 stdin 同样视为退出。
    pub const SHUTDOWN: &str = "shutdown";

    pub const ALL: &[(&str, &str)] =
        &[("COMPONENT_READY", COMPONENT_READY), ("SHUTDOWN", SHUTDOWN)];
}

/// 宿主 spawn sidecar 时按需加的环境变量名（团队版不加；Me 在自己的调用点填）。
pub mod env {
    /// Me 的 me-core 数据目录绝对路径（`<user_root>/me-core`）。
    pub const ME_CORE_DIR: &str = "STABLEDGE_ME_CORE_DIR";

    pub const ALL: &[(&str, &str)] = &[("ME_CORE_DIR", ME_CORE_DIR)];
}

/// codegen 枚举源：数值常量，生成 `SIDECAR_PIPE_<名>: Final[int]`。
pub const NUMBERS: &[(&str, u64)] = &[
    ("PROTOCOL_VERSION", PROTOCOL_VERSION),
    ("HELLO_TIMEOUT_MS", timing::HELLO_TIMEOUT_MS),
    ("READY_TIMEOUT_MS", timing::READY_TIMEOUT_MS),
    (
        "COMPONENT_START_TIMEOUT_MS",
        timing::COMPONENT_START_TIMEOUT_MS,
    ),
];
