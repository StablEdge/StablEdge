//! 纯终端授权（桥 1.4.0）的线上常量：插件 / MCP 的 OAuth、代码托管与 CLI 的设备码登录的方法名、
//! 推送事件名、桥自己的错误码。从 `protocol.rs` 拆出（行数护栏），由它经 `#[path]` 挂成子模块，并在
//! `protocol::methods` / `events` / `codes` 里整组再导出，调用方照旧写 `methods::PLUGIN_OAUTH_BEGIN`。
//! 分派在 `oauth.rs`，flow 归属在 `oauth_flows.rs`。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。

/// 方法名。
pub(super) mod methods {
    /// 插件各 OAuth 凭据的授权状态：`{plugin_id}` → `[{credential_id, kind, status, needs_client_secret}]`，`status` 取 `authorized` / `not_authorized` / `reauth_required` / `pending`。
    pub const PLUGIN_OAUTH_STATUS: &str = "plugin.oauth.status";
    /// 发起插件授权：`{plugin_id, credential_id, open_browser?}`（`auto` / `never`）→ `{flow_id, authorization_url, redirect_uri, expires_at, browser_opened, manual_paste, callback_kind}`；随即推 `plugin.oauth.pending`，了结推 `plugin.oauth.completed`（只推给本连接）。`callback_kind` 是插件声明的回调方式（`loopback` / `custom_scheme` / `https_relay`）：custom_scheme 的 `redirect_uri` 是 `stabledge://…`，浏览器跳转后把地址栏里的完整地址用 `complete_manual` 交回来。
    pub const PLUGIN_OAUTH_BEGIN: &str = "plugin.oauth.begin";
    /// 把浏览器地址栏里的回调地址交回来：`{flow_id, callback_url}` → `{ok}`；结果另推 `plugin.oauth.completed`。
    pub const PLUGIN_OAUTH_COMPLETE_MANUAL: &str = "plugin.oauth.complete_manual";
    /// 取消本连接发起的一次插件授权：`{flow_id}` → `{ok}`；取消后不再推 `completed`。
    pub const PLUGIN_OAUTH_CANCEL: &str = "plugin.oauth.cancel";
    /// 存插件 OAuth client secret：`{plugin_id, credential_id, secret}` → `{ok}`；`secret` 不进日志。
    pub const PLUGIN_OAUTH_CLIENT_SECRET_SET: &str = "plugin.oauth.client_secret.set";
    /// 断开插件授权：`{plugin_id, credential_id}` → `{ok, revoked}`（`revoked`：声明了吊销地址、发了吊销请求）。
    pub const PLUGIN_OAUTH_DISCONNECT: &str = "plugin.oauth.disconnect";
    /// 发起 MCP 登录：`{server_id, open_browser?}`（`server_id` 也认服务器名）→ 同 `plugin.oauth.begin`；了结推 `mcp.oauth.completed`。
    pub const MCP_OAUTH_BEGIN: &str = "mcp.oauth.begin";
    /// 同 `plugin.oauth.complete_manual`，用于 MCP 登录。
    pub const MCP_OAUTH_COMPLETE_MANUAL: &str = "mcp.oauth.complete_manual";
    /// 取消本连接发起的一次 MCP 登录：`{flow_id}` → `{ok}`。
    pub const MCP_OAUTH_CANCEL: &str = "mcp.oauth.cancel";
    /// MCP 登出（同设置页）：`{server_id}` → `{ok}`。
    pub const MCP_OAUTH_LOGOUT: &str = "mcp.oauth.logout";
    /// 代码托管设备码登录：`{host?, qr?}`（不给 `host` 用宿主配置的默认）→ `{flow_id, verification_url, user_code, expires_at, interval, host, qr_modules?}`；了结推 `forge.oauth.completed`。
    pub const FORGE_OAUTH_START: &str = "forge.oauth.start";
    /// 取消本连接发起的一次设备码登录：`{flow_id}` → `{ok}`。
    pub const FORGE_OAUTH_CANCEL: &str = "forge.oauth.cancel";
    /// CLI 目录登录：`{entry_id, qr?}` → 设备码类 `{flow_id, verification_url, expires_at, qr_modules?}`（了结推 `cli.oauth.completed`）；终端类 `{run_yourself: {program, args, command_line, exec}}`，宿主不代跑。`exec`（能力 `cli.login.run_here`）是 `{program, args, env_remove, env: {PATH}, cwd}`：客户端前台代跑时去掉 `env_remove` 里的变量、设上 `env`、在 `cwd` 里跑，跑完调 `cli.login.recheck`；只从目录条目生成，请求里的其他参数不看。
    pub const CLI_LOGIN_START: &str = "cli.login.start";
    /// 取消本连接发起的一次 CLI 设备码登录：`{flow_id}` → `{ok}`。
    pub const CLI_LOGIN_CANCEL: &str = "cli.login.cancel";
    /// 跑完登录命令后重新查一次（能力 `cli.login.run_here`）：`{entry_id}` → `{state, account?, logged_in}`（`state` 同图形版登录状态：`logged_in` / `logged_out` / `logging_in` / `not_installed` / …）；查完广播 `manage_changed {kind: cli}`。以本应答为准，子进程退出码不作数。
    pub const CLI_LOGIN_RECHECK: &str = "cli.login.recheck";
}

/// 推送事件名。
pub(super) mod events {
    /// 本连接发起的插件授权在等回调：`{flow_id, plugin_id, credential_id, expires_at}`（毫秒）。
    pub const PLUGIN_OAUTH_PENDING: &str = "plugin.oauth.pending";
    /// 插件授权了结（只推给发起的连接）：`{flow_id, plugin_id, credential_id, ok, error_code?, message?, message_key?, params?}`；`error_code` 复用 `PLUGIN_OAUTH_*`。
    pub const PLUGIN_OAUTH_COMPLETED: &str = "plugin.oauth.completed";
    /// MCP 登录了结：`{flow_id, server_id, ok, …}`，失败字段同上（`LOCAL_MCP_*`）。
    pub const MCP_OAUTH_COMPLETED: &str = "mcp.oauth.completed";
    /// 设备码登录了结：`{flow_id, host, ok, …}`，失败字段同上（`FORGE_OAUTH_*`）。
    pub const FORGE_OAUTH_COMPLETED: &str = "forge.oauth.completed";
    /// CLI 设备码登录了结：`{flow_id, entry_id, ok, …}`，失败字段同上（`LOCAL_CLI_*`）。
    pub const CLI_OAUTH_COMPLETED: &str = "cli.oauth.completed";
}

/// 桥自己的错误码。
pub(super) mod codes {
    /// 这次授权已经不在了（超时、取消、已了结、不是本连接发起的），或授权被别处顶掉（了结推送里也用它）。
    /// 处理：关掉授权浮层，让用户重新发起；不要自动重试。
    pub const OAUTH_FLOW_NOT_FOUND: &str = "TUI_BRIDGE_OAUTH_FLOW_NOT_FOUND";
    /// 粘回来的地址不是这次授权的回调（host、port、path 对不上，或 state 不对）。
    /// 处理：留在粘贴框里，把 `message` 给用户看，让用户改了再交。
    pub const OAUTH_MANUAL_INVALID: &str = "TUI_BRIDGE_OAUTH_MANUAL_INVALID";
    /// 对中转（https_relay）授权调了 `complete_manual`：这类授权 `manual_paste` 为 `false`，回调落在中转服务上，不收粘贴。（custom_scheme 插件从 0.4.6 起在纯终端也能发起，`plugin.oauth.begin` 不再回本码。）
    /// 处理：把 `message` 给用户看，不要重试；授权仍在进行，等 `plugin.oauth.completed`。
    pub const OAUTH_CALLBACK_UNSUPPORTED: &str = "TUI_BRIDGE_OAUTH_CALLBACK_UNSUPPORTED";
    /// `forge.oauth.start` 没给 `host`，宿主配置里也没有开放设备码登录的代码托管平台。
    /// 处理：把 `message` 给用户看，让用户指定主机名后重发 `forge.oauth.start {host}`。
    pub const OAUTH_NO_DEFAULT_FORGE: &str = "TUI_BRIDGE_OAUTH_NO_DEFAULT_FORGE";
    /// `cli.login.recheck` 的条目在目录里，但不是 CLI 登录类（远程 MCP 条目走 MCP OAuth）；不在目录里仍回 `LOCAL_CLI_CATALOG_NOT_FOUND`。
    /// 处理：把 `message` 给用户看，关掉登录浮层；不要重试。
    pub const CLI_LOGIN_NOT_TERMINAL: &str = "TUI_BRIDGE_CLI_LOGIN_NOT_TERMINAL";
}
