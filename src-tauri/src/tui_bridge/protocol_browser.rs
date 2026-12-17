//! 密码保管箱与 Agent 浏览器设置（C9）的桥常量：方法名、错误码、能力串。经 `protocol::browser` 引用。
//!
//! 业务在 `commands::browser_credential_core` 与 `commands::agent_browser_settings_core`，图形版命令调
//! 同一批函数。写操作签当前账号的作用域令牌，守卫同图形版；成功后广播
//! `manage_changed {kind}`（`kind` 见 [`changed_kinds`]）。应答字段一律 snake_case。
//! 与图形版的差异：`agent_browser.settings.*` 不回 `profile_dir`（本机路径不进终端）；
//! `browser.credentials.upsert` 带 `id` 和 `browser.credentials.delete` 只认属于这个 `owner` 的条目。

/// 方法名。
pub(super) mod methods {
    /// 列出保管箱条目：`{owner?}`（`user` / `agent`，缺省 `user`）→ `{items: [{id, domain, username, owner, verified, updated_at}]}`，按更新时间倒序；不带密码，也不带密文。
    pub const CREDENTIALS_LIST: &str = "browser.credentials.list";
    /// 新增或整条覆盖：`{id?, domain, username, password, owner?}` → `{item}`（同 list 的一项）。每次都要完整的用户名和密码（不支持只改用户名）；`id` 缺省或空串是新建（同一域名、owner、用户名已有的行会被覆盖），给了 `id` 但不属于这个 `owner` 回 `BROWSER_CREDENTIAL_NOT_FOUND`。整行在敏感方法表里，用完清零。
    pub const CREDENTIALS_UPSERT: &str = "browser.credentials.upsert";
    /// 删除：`{id, owner?, confirm: true}` → `{deleted, items}`；`deleted` 为 `false` 表示没有这条或不属于这个 `owner`，`items` 是删除后这个 `owner` 的列表。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const CREDENTIALS_DELETE: &str = "browser.credentials.delete";
    /// Agent 浏览器设置：`{}` → `{login_mode, remembered_sites, backend, active_sessions}`；`login_mode` 为 `auto` / `ask` / `off`，`backend` 为 `edge_cdp` / `webview2`。
    pub const SETTINGS_GET: &str = "agent_browser.settings.get";
    /// 切换登录态模式：`{login_mode}` → 同 get。与 agent 动作 `set_login_sharing` 同一路径（回写 Cookie、关停 agent 浏览器进程、写设置）。
    pub const SETTINGS_SET: &str = "agent_browser.settings.set";
    /// 清空 `ask` 模式下记住的站点选择：`{confirm: true}` → 同 get。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const LOGIN_CHOICES_CLEAR: &str = "agent_browser.login_choices.clear";
}

/// 归这里分派的方法名前缀。
pub(super) const METHOD_PREFIXES: [&str; 3] = [
    "browser.credentials.",
    "agent_browser.settings.",
    "agent_browser.login_choices.",
];

/// `hello.host.capabilities` 里的能力串，以后只增不改：`browser.vault` 是 `browser.credentials.*`
/// 三个方法，`agent_browser.settings` 是 `agent_browser.*` 三个方法。
pub(super) const CAPABILITIES: [&str; 2] = ["browser.vault", "agent_browser.settings"];

/// 写操作成功后 `manage_changed` 的 `kind`。
pub(super) mod changed_kinds {
    /// 保管箱条目变了（`id` 是那一条）。
    pub const VAULT: &str = "browser.vault";
    /// Agent 浏览器设置变了。
    pub const SETTINGS: &str = "agent_browser.settings";
}

/// 错误码（宿主保管箱自己的码 `BROWSER_CREDENTIAL_*` 原样透传，见 `docs/error-codes.md`）。
pub(super) mod codes {
    /// `owner` 不是 `user` / `agent`。
    /// 处理：客户端的取值写错了，不要重试。
    pub const OWNER_INVALID: &str = "TUI_BRIDGE_BROWSER_OWNER_INVALID";
    /// 保管箱打不开：主密钥取不到（系统钥匙串不可用）或数据库打不开。
    /// 处理：提示检查系统钥匙串服务（Linux 要有 Secret Service），可以稍后重试。
    pub const VAULT_UNAVAILABLE: &str = "TUI_BRIDGE_BROWSER_VAULT_UNAVAILABLE";
    /// `login_mode` 不是 `auto` / `ask` / `off`。
    /// 处理：客户端的取值写错了，不要重试。
    pub const MODE_INVALID: &str = "TUI_BRIDGE_AGENT_BROWSER_MODE_INVALID";
}
