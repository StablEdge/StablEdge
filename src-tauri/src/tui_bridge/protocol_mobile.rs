//! 桥协议里手机随行设置的方法、事件与能力位（`protocol` 的子模块，从 `protocol.rs` 拆出以守行数线）。
//!
//! 与其他 `protocol_<名>.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 把下面 `mod methods` /
//! `mod events` 的常量和 `///` 注释按文件名顺序接在 `docs/桥协议.md` 方法表、事件表里 `protocol.rs` 的
//! 条目后面；`protocol.rs` 以 `mobile_methods` / `mobile_events` 的名字再导出。
//! 宿主在 `hello.host.capabilities` 里列 [`MOBILE_CAPABILITIES`]，客户端据此决定显示哪些设置入口
//! （老宿主不列，等同不支持）。

/// 方法名。
pub(in crate::tui_bridge) mod methods {
    /// 手机连接状态：`{available, beta_settable, enabled, listening, online, devices, relay}`（每台设备另带 `safety_allowed`、`safety_key_registered`；`relay` 为 `{enabled, state, code}`，`state` 取 `disabled` / `connecting` / `online` / `backoff` / `error` / `revoked`）；手机连接（Beta）没开时只回 `{available: false, beta_settable: true}`。
    pub const MOBILE_STATUS: &str = "mobile.status";
    /// 「允许手机连接」开关：`{enabled}`，回同 `mobile.status`。关掉立即断开所有手机。
    pub const MOBILE_SET_ENABLED: &str = "mobile.set_enabled";
    /// 「手机连接（Beta）」总闸：`{enabled}`，回同 `mobile.status`；需已登录。关掉立即作废二维码、断开所有手机并停止监听。宿主在 `hello.mobile.beta_settable` 声明支持。
    pub const MOBILE_BETA_SET: &str = "mobile.beta_set";
    /// 出一张配对二维码（旧码作废）：回 `{uri, modules, expires_at, hosts, port, relay_url, short_uri, short_modules, short_min_app}`，`modules` 是不含静区的模块矩阵。`short_uri` / `short_modules` 是同一令牌的 v3 短码（开了中转是 `m=rly`，否则 `m=lan`；出不了时为 null），只有 App ≥ `short_min_app` 认；终端在 v2 画不下时改画短码、旁边提示版本要求，并留按键切回 v2。
    pub const MOBILE_PAIR_START: &str = "mobile.pair.start";
    /// 收起二维码：令牌作废；没有已配对设备就连监听一起停。
    pub const MOBILE_PAIR_CANCEL: &str = "mobile.pair.cancel";
    /// 移除一台已配对的手机：`{device_id}`；在线的立即断开。
    pub const MOBILE_DEVICES_REVOKE: &str = "mobile.devices.revoke";
    /// 对手机的配对请求作决定：`{request_id, allow}`，回 `{resolved}`；与图形版确认框先回的生效，后回的、已超时的得 `false`。
    pub const MOBILE_PAIR_DECIDE: &str = "mobile.pair.decide";
    /// 「经中转连接」开关：`{enabled}`，回同 `mobile.status`（其中 `relay` 为 `{enabled, state, code}`）。关掉只断开中转控制连接，局域网照常；已配对手机不用重新配对。宿主在 `hello.host.capabilities` 列 `mobile.relay` 时支持。
    pub const MOBILE_RELAY_SET: &str = "mobile.relay.set";
    /// 对手机登记安全档公钥作决定：`{request_id, allow}`，回 `{resolved}`；与图形版确认框先回的生效，后回的、已超时的得 `false`。宿主列 `mobile.safety_key` 时支持。
    pub const MOBILE_SAFETY_KEY_DECIDE: &str = "mobile.safety_key.decide";
    /// 「允许此手机调整安全档」开关：`{device_id, allowed}` → `{}`；关掉同时清除这台手机的审批公钥。设备不在回 `MOBILE_DEVICE_UNKNOWN`。宿主列 `mobile.device_safety` 时支持。
    pub const MOBILE_DEVICES_SAFETY_SET: &str = "mobile.devices.safety_set";
}

/// 推送事件名。
pub(in crate::tui_bridge) mod events {
    /// 已配对手机第一次出示安全档公钥、等本机确认：`{request_id, device_id, device_name, model, fingerprint, expires_at}`（`fingerprint` 与手机上显示的同一串，`expires_at` 毫秒），广播。
    pub const MOBILE_SAFETY_KEY_REQUEST: &str = "mobile_safety_key_request";
    /// 公钥登记了结：`{request_id, outcome}`（`outcome` 为 `accepted` / `rejected` / `timeout`），广播。
    pub const MOBILE_SAFETY_KEY_RESOLVED: &str = "mobile_safety_key_resolved";
}

/// `hello.host.capabilities` 里的手机设置能力位，依次对应上面三个方法。
pub(in crate::tui_bridge) const MOBILE_CAPABILITIES: [&str; 3] =
    ["mobile.relay", "mobile.safety_key", "mobile.device_safety"];
