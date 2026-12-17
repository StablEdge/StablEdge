//! 本地模型核心（StablEdge Me，终端命令 `/models`）的线上常量：方法名、推送、能力串、参数名。由 `me_core.rs`
//! 用 `#[path]` 挂成子模块 `names`，不经 `protocol.rs` 再导出。`scripts/gen-bridge-protocol-doc.mjs` 照样扫进
//! `docs/桥协议.md`。
//!
//! 和图形版的 `me_core_*` / `me_key_origins_*` 命令一一对应，业务同一份（`me_core::ops`）：配置代调走同一份白名单，
//! 终端不另开口子。团队版不认这些方法（落到未知方法），也不列能力串。
//! 不另起错误码：核心没就绪回 `ME_CORE_NOT_READY`（可重试），白名单外的路径、核心的错误原样透传。
#![cfg_attr(not(feature = "me"), allow(dead_code))]

/// 方法名（敏感方法表 `protocol_secret.rs` 也引用，所以对整个桥可见）。
pub(in crate::tui_bridge) mod methods {
    /// （本族只有 StablEdge Me 有，能力 `me.models`。）核心运行状态：回 `{state, ...}`，同推送 `me_core_status` 的载荷（`ready` 带 `version`、`generation`，
    /// `restarting` 带 `attempt`，`failed` 带 `code`、`message`）。
    pub const ME_STATUS: &str = "me.status";
    /// 重试（写）：让 sidecar 里的组件重新初始化，不重启 sidecar。回调用后的状态（同 `me.status`）。
    pub const ME_RESTART: &str = "me.restart";
    /// 代调核心的配置接口（写）：`{method, path, query?, body?}`，`path` 必须命中宿主白名单（同图形版
    /// `me_core_config_request`）。回 `{status, body}`：核心的原样回复，`body` 不是 JSON 时是字符串。
    /// 带 Key 的字段不走这里，Key 只走 `me.key.set`。
    pub const ME_CONFIG_REQUEST: &str = "me.config.request";
    /// 保存或更换一把模型 Key（写，敏感方法）：`{provider, slot, secret}`。只写系统凭据库，明文用完即清零，
    /// 不进日志、不回显。回 `{applied: true}`。
    pub const ME_KEY_SET: &str = "me.key.set";
    /// 删除一把模型 Key（写），连同它的来源信任地址：`{provider, slot}`，回 `{}`。
    pub const ME_KEY_DELETE: &str = "me.key.delete";
    /// 全部 Key 的来源信任地址（写保护同图形版）：回 `{keys: [{key_ref, origins: [..]}]}`。
    pub const ME_ORIGINS_LIST: &str = "me.origins.list";
    /// 允许这把 Key 发往这些地址（写，1～20 个，幂等）：`{key_ref, origins}`，回 `{origins}`（现在的全部）。
    /// 终端要先让用户确认地址再调（同图形版的两道确认）。
    pub const ME_ORIGINS_TRUST: &str = "me.origins.trust";
    /// 撤销这把 Key 的这些地址（写）：`{key_ref, origins}`，回 `{origins}`（剩下的）。
    pub const ME_ORIGINS_UNTRUST: &str = "me.origins.untrust";

    /// 本族全部方法。
    pub const ALL: [&str; 8] = [
        ME_STATUS,
        ME_RESTART,
        ME_CONFIG_REQUEST,
        ME_KEY_SET,
        ME_KEY_DELETE,
        ME_ORIGINS_LIST,
        ME_ORIGINS_TRUST,
        ME_ORIGINS_UNTRUST,
    ];
}

/// 推送事件名。
pub(super) mod events {
    /// 核心状态变了（发给所有已认证连接）：载荷同 `me.status` 的应答。
    pub const ME_CORE_STATUS: &str = "me_core_status";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/models`。只有 StablEdge Me 列。
pub(super) const CAPABILITIES: [&str; 1] = ["me.models"];

/// 参数名与应答字段名。
pub(super) mod params {
    pub const PROVIDER: &str = "provider";
    pub const SLOT: &str = "slot";
    pub const SECRET: &str = "secret";
    pub const METHOD: &str = "method";
    pub const PATH: &str = "path";
    pub const QUERY: &str = "query";
    pub const BODY: &str = "body";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const STATUS: &str = "status";
    pub const KEY_REF: &str = "key_ref";
    pub const ORIGINS: &str = "origins";
    pub const KEYS: &str = "keys";
    pub const APPLIED: &str = "applied";
}
