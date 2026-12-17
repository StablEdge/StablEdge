//! 连接中心、渠道与插件管理（方案 C t1d）：`connect.*` / `channel.*` / `plugin.*`
//! （`plugin.oauth.*` 不归这里，先由 `oauth` 分派）。常量在 `protocol::connect`。
//!
//! 只做包装，不另写业务：每个方法调宿主里从图形版命令拆出的实现，图形版命令也改调同一份——
//!
//! | 方法族 | 实现 |
//! |---|---|
//! | `connect.overview` | `commands::connect_hub::overview_inner` |
//! | `channel.*`（除扫码） | `channel::commands_core`（配置读写、连接器启停、放行 / 忽略、原子建删号） |
//! | `channel.login.*` | `channel::qr_login_core`（取码、轮询、建号、重新扫码） |
//! | `plugin.enable/disable/uninstall` | `commands::plugins::lifecycle_core` |
//! | `plugin.install*` | `commands::plugins::install_core`；本机路径的校验在 [`plugin_package`] |
//!
//! 写操作先签当前账号的作用域令牌；配置类写操作再取 `account_write_guard`。建号、删号、扫码建号
//! 在服务层里自己拿锁并校验令牌，这里只传令牌，不再套一层（嵌套读锁会和账号切换互等）。
//! 破坏性或提权的操作（卸载、删号、装包）要带 `confirm: true`，确认在宿主侧判，不信客户端点过一下。

mod channel;
mod channel_extra;
mod channel_login;
mod plugin_package;
mod plugins;
mod views;

use std::sync::Arc;

use serde_json::Value;

use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::protocol::connect::methods;
use crate::tui_bridge::protocol::BridgeResult;

/// 归这里分派的方法名前缀（`manage/mod.rs` 据此转进来）。
pub(super) const METHOD_PREFIXES: &[&str] = &["connect.", "channel.", "plugin."];

/// 能力串（客户端 `tui/src/protocol/connect.rs` 有同名常量）。
mod capability {
    pub const CONNECT_OVERVIEW: &str = "connect.overview";
    pub const CHANNEL_MANAGE: &str = "channel.manage";
    pub const CHANNEL_LOGIN: &str = "channel.login";
    pub const PLUGIN_MANAGE: &str = "plugin.manage";
    pub const PLUGIN_INSTALL: &str = "plugin.install";
    /// 总开关、改账号设置、更新凭据、重载连接器、诊断信息（支 9a）。
    pub const CHANNEL_CONTROL: &str = "channel.control";
}

/// 本族在 `hello.host.capabilities` 里声明的能力串。
pub(super) fn capabilities() -> Vec<&'static str> {
    vec![
        capability::CONNECT_OVERVIEW,
        capability::CHANNEL_MANAGE,
        capability::CHANNEL_LOGIN,
        capability::PLUGIN_MANAGE,
        capability::PLUGIN_INSTALL,
        capability::CHANNEL_CONTROL,
    ]
}

/// 本族的入口：`method` 已确认带 [`METHOD_PREFIXES`] 里的某个前缀。
pub(super) async fn dispatch(
    _conn: &Arc<Connection>,
    method: &str,
    params: &Value,
) -> BridgeResult {
    match method {
        methods::CONNECT_OVERVIEW => channel::overview().await,
        methods::CHANNEL_LIST => channel::list().await,
        methods::CHANNEL_ACCOUNT_SET_ENABLED => channel::set_enabled(params).await,
        methods::CHANNEL_ACCOUNT_CREATE => channel::create(params).await,
        methods::CHANNEL_ACCOUNT_DELETE => channel::delete(params).await,
        methods::CHANNEL_CONNECTOR_START => channel::connector_start().await,
        methods::CHANNEL_CONNECTOR_STOP => channel::connector_stop().await,
        methods::CHANNEL_PEERS_PENDING => channel::pending().await,
        methods::CHANNEL_PEERS_APPROVE => channel::approve(params).await,
        methods::CHANNEL_PEERS_IGNORE => channel::ignore(params).await,
        methods::CHANNEL_LOGIN_START => channel_login::start(params).await,
        methods::CHANNEL_LOGIN_POLL => channel_login::poll(params).await,
        methods::CHANNEL_LOGIN_FINISH => channel_login::finish(params).await,
        methods::CHANNEL_LOGIN_CANCEL => channel_login::cancel(params).await,
        methods::PLUGIN_LIST => plugins::list().await,
        methods::PLUGIN_ENABLE => plugins::enable(params).await,
        methods::PLUGIN_DISABLE => plugins::disable(params).await,
        methods::PLUGIN_UNINSTALL => plugins::uninstall(params).await,
        methods::PLUGIN_INSTALL_PREVIEW => plugin_package::preview(params).await,
        methods::PLUGIN_INSTALL => plugin_package::install(params).await,
        methods::CHANNEL_MASTER_SET => channel_extra::master_set(params).await,
        methods::CHANNEL_ACCOUNT_UPDATE => channel_extra::account_update(params).await,
        methods::CHANNEL_ACCOUNT_SET_SECRET => channel_extra::set_secret(params).await,
        methods::CHANNEL_CONNECTOR_RESTART => channel_extra::connector_restart().await,
        methods::CHANNEL_DIAGNOSTICS => channel_extra::diagnostics().await,
        _ => Err(super::unsupported(method)),
    }
}

#[cfg(test)]
#[path = "connect_tests.rs"]
mod tests;
