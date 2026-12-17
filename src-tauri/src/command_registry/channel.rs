//! `channel` 领域命令注册（覆盖 `channel`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! channel_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::channel::commands::channel_config_get,
            crate::channel::commands::channel_config_set,
            crate::channel::account_commands::channel_account_create,
            crate::channel::account_commands::channel_account_delete,
            crate::channel::commands::channel_secret_set,
            crate::channel::commands::channel_secret_present,
            crate::channel::commands::channel_pending_peers,
            crate::channel::commands::channel_peer_approve,
            crate::channel::commands::channel_peer_ignore,
            crate::channel::commands::channel_send_text,
            crate::channel::commands::channel_connector_start,
            crate::channel::commands::channel_connector_status,
            crate::channel::commands::channel_account_inbound_status,
            crate::channel::commands::channel_connector_stop,
            crate::channel::wechat_commands::channel_wechat_qr_start,
            crate::channel::wechat_commands::channel_wechat_qr_poll,
            crate::channel::wechat_commands::channel_wechat_qr_cancel,
            crate::channel::wechat_commands::channel_wechat_account_create,
            crate::channel::wechat_reauth::channel_wechat_account_reauthorize,
        ] $($rest!),*)
    };
}
