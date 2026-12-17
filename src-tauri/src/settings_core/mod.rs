//! 设置写入的宿主共用主体：图形版命令和终端桥（`tui_bridge::settings_write`）调同一个函数，
//! 校验、落盘、副作用和写后通知只有一份。不在 `gui` 门控里：纯终端宿主 `stabledge-host` 也要编。
//!
//! - [`user_config`]：`UserConfig` 的部分更新 `apply_patch`（访问范围、终端日志、提示词补充、
//!   保留天数与 AI 运行预算，以及只给图形版薄入口用的知识库路径、插件开关）。
//! - [`general`]：sidecar 通用设置的读与部分更新 `patch`（运行方式、等待时间与卡片时限、提示词缓存、
//!   影子仓库排除），执行确认开关不归它。
//! - [`safety`]：安全设置的跨存储写入（执行确认 → 通用设置 → 用户配置 → 单对话访问范围，按固定顺序，
//!   写到一半失败交回已写好的字段）。
//! - [`models`]：角色模型（sidecar，宿主落盘副本）与兜底模型链（宿主为准，整表推给 sidecar）。
//! - [`subagent_ws`]：子代理工作区回收策略的部分更新（影子仓库排除规则在 [`general`]）。
//! - [`web_research`]：联网调研偏好（总开关与引擎）的部分更新。
//! - [`notify`]：写后通知 `settings_changed`，同时发给图形版窗口和所有终端。
//!
//! 每个写入函数成功后都调 [`notify::changed`]（谁发起的都调），这样另一端打开着的设置页能实时
//! 重读。载荷不带值，只说哪个 section 的哪些字段变了。

pub(crate) mod general;
pub(crate) mod models;
pub(crate) mod notify;
pub(crate) mod safety;
pub(crate) mod subagent_ws;
pub(crate) mod user_config;
pub(crate) mod web_research;

/// 这次写入是谁发起的：只进事件载荷和审计日志，不影响校验和落盘。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SettingsInitiator {
    /// 图形版设置页（Tauri 命令）。
    Desktop,
    /// 终端客户端（TUI 桥方法）。
    Terminal,
}

impl SettingsInitiator {
    /// 线上值：`settings_changed.initiator`。
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Desktop => INITIATOR_DESKTOP,
            Self::Terminal => INITIATOR_TERMINAL,
        }
    }
}

/// 本模块日志的 target（写后通知发不出去、scope 推送失败）。
pub(crate) const LOG_TARGET: &str = "stabledge::settings_core";

/// `settings_changed.initiator` 的两个取值。
pub(crate) const INITIATOR_DESKTOP: &str = "desktop";
pub(crate) const INITIATOR_TERMINAL: &str = "terminal";
