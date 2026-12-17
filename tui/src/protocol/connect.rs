//! 连接中心、渠道与插件管理（方案 C t1d）的线上常量，与宿主 `tui_bridge/protocol_connect.rs`
//! 和 `tui_bridge/manage/connect/views.rs` 对齐，改名两边一起改。
//!
//! 这一族的方法名、能力串和码里都不出现渠道名：哪个渠道能扫码只看 `channel.list` 回的 `qr_login`。

/// 方法名（和宿主同名）。
pub mod methods {
    pub const CONNECT_OVERVIEW: &str = "connect.overview";
    pub const CHANNEL_LIST: &str = "channel.list";
    pub const CHANNEL_ACCOUNT_SET_ENABLED: &str = "channel.account.set_enabled";
    pub const CHANNEL_ACCOUNT_CREATE: &str = "channel.account.create";
    pub const CHANNEL_ACCOUNT_DELETE: &str = "channel.account.delete";
    pub const CHANNEL_CONNECTOR_START: &str = "channel.connector.start";
    pub const CHANNEL_CONNECTOR_STOP: &str = "channel.connector.stop";
    pub const CHANNEL_PEERS_PENDING: &str = "channel.peers.pending";
    pub const CHANNEL_PEERS_APPROVE: &str = "channel.peers.approve";
    pub const CHANNEL_PEERS_IGNORE: &str = "channel.peers.ignore";
    pub const CHANNEL_LOGIN_START: &str = "channel.login.start";
    /// 宿主最多挂约 35 秒：只能异步发（见 `connect::app_connect`）。
    pub const CHANNEL_LOGIN_POLL: &str = "channel.login.poll";
    pub const CHANNEL_LOGIN_FINISH: &str = "channel.login.finish";
    pub const CHANNEL_LOGIN_CANCEL: &str = "channel.login.cancel";
    pub const PLUGIN_LIST: &str = "plugin.list";
    pub const PLUGIN_ENABLE: &str = "plugin.enable";
    pub const PLUGIN_DISABLE: &str = "plugin.disable";
    pub const PLUGIN_UNINSTALL: &str = "plugin.uninstall";
    pub const PLUGIN_INSTALL_PREVIEW: &str = "plugin.install.preview";
    pub const PLUGIN_INSTALL: &str = "plugin.install";
}

/// `hello.host.capabilities` 里的能力串（宿主 `manage/connect.rs` 的 `capability`）。
pub mod caps {
    pub const CONNECT_OVERVIEW: &str = "connect.overview";
    pub const CHANNEL_MANAGE: &str = "channel.manage";
    pub const CHANNEL_LOGIN: &str = "channel.login";
    pub const PLUGIN_MANAGE: &str = "plugin.manage";
    pub const PLUGIN_INSTALL: &str = "plugin.install";
}

/// 客户端要分支处理的码。确认码（t1c 的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`）不用分支：本端总是
/// 先让用户确认再带 `confirm: true` 发，万一回了照常把说明给用户看。
pub mod codes {
    /// 预览过期或包变了：重新预览。
    pub const MANAGE_STALE: &str = "TUI_BRIDGE_MANAGE_STALE";
    /// 这个渠道不能扫码：改走填凭据。
    pub const CHANNEL_LOGIN_UNSUPPORTED: &str = "TUI_BRIDGE_CHANNEL_LOGIN_UNSUPPORTED";
    /// 启用时顶栏分区被别的插件占着（服务层原码）：问用户要不要替换。
    pub const PLUGIN_TOPBAR_CONFLICT: &str = "PLUGIN_TOPBAR_CONFLICT";
    /// 重新扫码的人换了号（服务层原码）：问用户要不要换成新号。
    pub const REAUTH_IDENTITY_CHANGED: &str = "CHANNEL_REAUTH_IDENTITY_CHANGED";
    /// 0.4.6 之前宿主回的旧码名（带渠道名），再认一个版本。
    pub const LEGACY_REAUTH_IDENTITY_CHANGED: &str = "CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED";

    /// 是不是「重新扫码换了号」（新旧码名都认）。
    pub fn is_reauth_identity_changed(code: &str) -> bool {
        code == REAUTH_IDENTITY_CHANGED || code == LEGACY_REAUTH_IDENTITY_CHANGED
    }
}

/// 参数名与应答字段名。
pub mod params {
    pub const PROVIDER: &str = "provider";
    pub const ACCOUNT_ID: &str = "account_id";
    pub const PEER_ID: &str = "peer_id";
    pub const ENABLED: &str = "enabled";
    pub const CONFIRM: &str = "confirm";
    pub const PERMISSION: &str = "permission";
    pub const MODEL_KEY: &str = "model_key";
    pub const SECRET: &str = "secret";
    pub const SESSION_ID: &str = "session_id";
    pub const VERIFY_CODE: &str = "verify_code";
    pub const CONFIRM_IDENTITY_CHANGE: &str = "confirm_identity_change";
    pub const PLUGIN_ID: &str = "plugin_id";
    pub const REPLACE_CONFLICTS: &str = "replace_conflicts";
    pub const PURGE_DATA: &str = "purge_data";
    pub const PACKAGE_PATH: &str = "package_path";
    pub const PREVIEW_ID: &str = "preview_id";
    pub const DEVELOPER_MODE: &str = "developer_mode";
    pub const GRANTED_OPTIONAL_PERMISSIONS: &str = "granted_optional_permissions";
    pub const APPROVE_TRUSTED_WORKERS: &str = "approve_trusted_workers";
    pub const WORKER: &str = "worker";
    pub const QR_MODULES: &str = "qr_modules";
    pub const STATE: &str = "state";
}

/// `channel.login.poll` 的 `state`。
pub mod login_state {
    pub const WAITING: &str = "waiting";
    pub const SCANNED: &str = "scanned";
    pub const NEED_VERIFY_CODE: &str = "need_verify_code";
    pub const VERIFY_CODE_BLOCKED: &str = "verify_code_blocked";
    pub const EXPIRED: &str = "expired";
    pub const ALREADY_BOUND: &str = "already_bound";
    pub const CONFIRMED: &str = "confirmed";
}

/// `plugin.install.preview` 的 `signature`。
pub mod signature {
    pub const OFFICIAL: &str = "official";
    pub const UNSIGNED: &str = "unsigned";
    pub const INVALID: &str = "invalid";
}

/// 插件项的 `status` 里算「已启用」的值。
pub const PLUGIN_ENABLED: &str = "enabled";
/// 插件项的 `status` 里算「已停用」的值（其余状态原样显示）。
pub const PLUGIN_DISABLED: &str = "disabled";
/// 可选权限里只有宿主级（`worker == "host"`）的能在终端里勾选授予。
pub const HOST_WORKER: &str = "host";
/// 渠道账号的权限档，由低到高；新账号默认第一档（只读）。
pub const PERMISSIONS: [&str; 3] = ["read-only", "workspace-write", "full"];

/// 远端控制一级页的卡片动作（支 9a，能力 `channel.control`）：与宿主 `protocol_connect.rs` 同名。
pub mod control {
    pub const CAPABILITY: &str = "channel.control";
    /// `{enabled, confirm?}`：关掉要 `confirm`，确认码带 `enabled_accounts`。
    pub const MASTER_SET: &str = "channel.master.set";
    /// `{account_id, provider?, model_key?, permission?, allow_send_files?, peer_approval?, proxy_url?, confirm?}`。
    pub const ACCOUNT_UPDATE: &str = "channel.account.update";
    /// `{account_id, provider?, secret}`：空串清除。
    pub const ACCOUNT_SET_SECRET: &str = "channel.account.set_secret";
    pub const CONNECTOR_RESTART: &str = "channel.connector.restart";
    /// `{}` → `{diagnostics, text}`。
    pub const DIAGNOSTICS: &str = "channel.diagnostics";
    pub const ALLOW_SEND_FILES: &str = "allow_send_files";
    pub const PEER_APPROVAL: &str = "peer_approval";
    pub const PROXY_URL: &str = "proxy_url";
    pub const FIELD_ENABLED_ACCOUNTS: &str = "enabled_accounts";
    pub const FIELD_TEXT: &str = "text";
    /// `peer_approval` 的取值。
    pub const APPROVALS: [&str; 2] = ["auto", "manual"];
}

#[cfg(test)]
mod tests {
    use super::codes;

    #[test]
    fn reauth_identity_change_accepts_the_new_and_the_legacy_code() {
        assert!(codes::is_reauth_identity_changed(
            codes::REAUTH_IDENTITY_CHANGED
        ));
        assert!(codes::is_reauth_identity_changed(
            codes::LEGACY_REAUTH_IDENTITY_CHANGED
        ));
        assert!(!codes::is_reauth_identity_changed(codes::MANAGE_STALE));
    }
}
