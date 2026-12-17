//! 终端改设置（方案 C N7–N12）的桥方法名、字段、错误码与推送，值与宿主
//! `tui_bridge/protocol_settings_write.rs` 逐字一致（参数和应答见那里的文档）。能力串在
//! [`super::host_info`]（`SETTINGS_WRITE*`）。
//!
//! 所有 `set` 都是部分更新，回的形状同对应的 `get`；带上次读到的值作 `base`，宿主当前值不同就回
//! [`codes::STALE`]（错误对象带 `current`）。放宽安全的改动宿主回确认码（带 `changes`），确认后带
//! `confirm: true` 原样重发。

/// 运行方式：编排开关、细粒度待办、最大迭代、子代理并发（带 `limits`）。
pub const RUNTIME_GET: &str = "settings.runtime.get";
pub const RUNTIME_SET: &str = "settings.runtime.set";
/// 提示词补充：`{items: [{pipeline, content, enabled}], pipelines, max_chars}`。
pub const PROMPT_SUPPLEMENT_GET: &str = "settings.prompt_supplement.get";
/// `{pipeline, content, enabled?, base?}`：只替换这条管线，`content` 为空就是删掉。
pub const PROMPT_SUPPLEMENT_SET: &str = "settings.prompt_supplement.set";
/// 安全设置：`{thread_id?}`，回执行确认、等待时间、不计时的卡片类别、访问范围 `{global, effective, source}`、
/// 终端日志读取，另带卡片类别全集与 `limits`。
pub const SAFETY_GET: &str = "settings.safety.get";
/// 部分更新；`thread_access_scope` 要带 `thread_id`。放宽类改动先回确认码。
pub const SAFETY_SET: &str = "settings.safety.set";
/// 联网调研：`{enabled, engine, engines}`。
pub const WEB_RESEARCH_GET: &str = "settings.web_research.get";
pub const WEB_RESEARCH_SET: &str = "settings.web_research.set";
/// 子代理工作区：`{idle_days, max_repo_gb, shadow_warn_gb, shadow_excludes, limits}`，两个 GB 字段 `null` 为不限。
pub const SUBAGENT_WS_GET: &str = "settings.subagent_ws.get";
pub const SUBAGENT_WS_SET: &str = "settings.subagent_ws.set";
/// 模型：`{assignments, efforts, slots, models, fallback_models, prompt_cache_ttl, prompt_cache_ttls, limits}`，
/// 没指派的槽位为 `auto`。写槽位包在 `assignments` 里：`{assignments: {槽位: key}, base: {assignments: {槽位: 旧值}}}`。
pub const MODELS_GET: &str = "settings.models.get";
pub const MODELS_SET: &str = "settings.models.set";

/// 参数与应答里的字段名。
pub mod fields {
    pub const BASE: &str = "base";
    pub const CONFIRM: &str = "confirm";
    /// `{字段: {min, max}}`。
    pub const LIMITS: &str = "limits";
    pub const MIN: &str = "min";
    pub const MAX: &str = "max";
    /// `TUI_BRIDGE_SETTINGS_STALE` 的错误对象：宿主当前值（同 `get` 的形状）。
    pub const CURRENT: &str = "current";
    /// 确认码的错误对象：要确认的改动 `[{field, from, to}]`。
    pub const CHANGES: &str = "changes";
    pub const FIELD: &str = "field";
    pub const FROM: &str = "from";
    pub const TO: &str = "to";
    /// 提示词补充。
    pub const ITEMS: &str = "items";
    pub const PIPELINE: &str = "pipeline";
    pub const PIPELINES: &str = "pipelines";
    pub const CONTENT: &str = "content";
    pub const ENABLED: &str = "enabled";
    /// 安全设置。
    pub const THREAD_ID: &str = "thread_id";
    pub const CONFIRMATION_ENABLED: &str = "confirmation_enabled";
    pub const APPROVAL_TIMEOUT_SECONDS: &str = "approval_timeout_seconds";
    pub const UNTIMED_CARD_CATEGORIES: &str = "untimed_card_categories";
    pub const CARD_TIMEOUT_CATEGORIES: &str = "card_timeout_categories";
    pub const ACCESS_SCOPE: &str = "access_scope";
    pub const THREAD_ACCESS_SCOPE: &str = "thread_access_scope";
    pub const TERMINAL_LOGS_READABLE: &str = "terminal_logs_readable";
    /// 命令行无人值守一轮最多到哪一档（桥 1.9.0 起，老宿主没有）。
    pub const CLI_UNATTENDED_PROFILE: &str = "cli_unattended_profile";
    /// `access_scope` 对象里的全局值与生效值。
    pub const SCOPE_GLOBAL: &str = "global";
    pub const SCOPE_EFFECTIVE: &str = "effective";
    /// 联网调研。
    pub const ENGINE: &str = "engine";
    pub const ENGINES: &str = "engines";
    /// 子代理工作区。
    pub const IDLE_DAYS: &str = "idle_days";
    pub const MAX_REPO_GB: &str = "max_repo_gb";
    pub const SHADOW_WARN_GB: &str = "shadow_warn_gb";
    pub const SHADOW_EXCLUDES: &str = "shadow_excludes";
    /// 模型。
    pub const ASSIGNMENTS: &str = "assignments";
    pub const SLOTS: &str = "slots";
    pub const MODELS: &str = "models";
    pub const FALLBACK_MODELS: &str = "fallback_models";
    pub const PROMPT_CACHE_TTL: &str = "prompt_cache_ttl";
    pub const PROMPT_CACHE_TTLS: &str = "prompt_cache_ttls";
    /// 没指派模型的槽位的取值（跟随默认）。
    pub const AUTO: &str = "auto";
    /// `settings_changed` 的载荷：哪一组变了。
    pub const SECTION: &str = "section";
}

/// 客户端要分支处理的码（确认码沿用管理面的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，见
/// [`super::threads_manage::codes::CONFIRM_REQUIRED`]）。
pub mod codes {
    /// 另一端刚改过：用错误对象里的 `current` 刷新面板，让用户在新值上重改。
    pub const STALE: &str = "TUI_BRIDGE_SETTINGS_STALE";
}

/// 推送事件名。
pub mod events {
    /// 某一组设置被改了（图形版或终端发起都推）：`{section, fields, initiator}`，不带值。
    pub const SETTINGS_CHANGED: &str = "settings_changed";
}

/// 可写的组（`settings.<section>.get/set` 的中段，也是 `/settings <section>` 的参数）。
pub mod sections {
    pub const RUNTIME: &str = "runtime";
    pub const PROMPT_SUPPLEMENT: &str = "prompt_supplement";
    pub const SAFETY: &str = "safety";
    pub const WEB_RESEARCH: &str = "web_research";
    pub const SUBAGENT_WS: &str = "subagent_ws";
    pub const MODELS: &str = "models";
}

/// 访问范围的两个取值。
pub mod scopes {
    pub const RESTRICTED: &str = "restricted";
    pub const FULL: &str = "full";
}

/// 命令行无人值守档（`cli_unattended_profile`、`turn.send.unattended_profile`、`exec --profile`），
/// 从严到宽；同宿主 `RemotePermission`。
pub const UNATTENDED_PROFILES: [&str; 3] = ["read-only", "workspace-write", "full"];
