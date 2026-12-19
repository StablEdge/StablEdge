//! `focus` 领域命令注册（覆盖 `focus`, `focus_portal`, `focus_store`, `focus_terminal`, `focus_remote`,
//! `focus_file`, `focus_pick`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! focus_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::focus::focus_list_targets,
            crate::commands::focus::focus_capabilities,
            crate::commands::focus::focus_preview,
            crate::commands::focus::focus_snapshot,
            crate::commands::focus::focus_watch_start,
            crate::commands::focus::focus_watch_stop,
            crate::commands::focus_portal::focus_portal_select,
            crate::commands::focus_portal::focus_portal_release,
            crate::commands::focus_portal::focus_portal_cancel,
            crate::commands::focus_store::focus_config_list,
            crate::commands::focus_store::focus_config_put,
            crate::commands::focus_store::focus_config_move,
            crate::commands::focus_store::focus_version_record,
            crate::commands::focus_store::focus_version_list,
            crate::commands::focus_store::focus_version_delete,
            crate::commands::focus_terminal::focus_terminal_watch_start,
            crate::commands::focus_terminal::focus_terminal_excerpt,
            crate::commands::focus_terminal::focus_terminal_grant,
            crate::commands::focus_terminal::focus_terminal_revoke,
            crate::commands::focus_terminal::focus_terminal_revoke_shell,
            crate::commands::focus_remote::focus_remote_bind,
            crate::commands::focus_remote::focus_remote_unbind,
            crate::commands::focus_remote::focus_remote_send,
            crate::commands::focus_remote::focus_remote_recent_senders,
            crate::commands::focus_file::focus_file_watch_start,
            crate::commands::focus_file::focus_file_peek,
            crate::commands::focus_pick::focus_pick_bootstrap,
            crate::commands::focus_pick::focus_pick_submit,
            crate::commands::focus_pick::focus_pick_cancel,
        ] $($rest!),*)
    };
}
