//! 登记点（me-strip [registry]）：统一同步 `sync/` 的命令（同步状态、消息中心、审批、内容合规）与派发白名单。
//! 链里排在 `storage_commands!` 与 `storage_tail_commands!` 之间（原先就夹在 storage 列表这个位置）。
//! `sync/` 只属于团队版：这些条目带 `#[cfg(not(feature = "me"))]`（StablEdge Me D12b）；
//! 派发白名单命令两种形态都在（Me 里名单恒空，见 `crate::team_sync::dispatch_prefs`）。

macro_rules! team_sync_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            #[cfg(not(feature = "me"))]
            crate::sync::commands::sync_activate,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::sync_deactivate,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::sync_reconnect,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::sync_note_revisions,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::sync_pull_now,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::sync_status,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::notifications_list,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::notifications_mark,
            #[cfg(not(feature = "me"))]
            crate::sync::commands::notifications_read_all,
            crate::commands::dispatch_allowlist::dispatch_allowlist_list,
            crate::commands::dispatch_allowlist::dispatch_allowlist_set,
            crate::commands::dispatch_allowlist::dispatch_allowlist_remove,
            #[cfg(not(feature = "me"))]
            crate::sync::approval::commands::approval_get,
            #[cfg(not(feature = "me"))]
            crate::sync::approval::commands::approval_decide,
            #[cfg(not(feature = "me"))]
            crate::sync::content_audit::commands::notifications_context,
            #[cfg(not(feature = "me"))]
            crate::sync::content_audit::commands::notifications_act,
            #[cfg(not(feature = "me"))]
            crate::sync::content_audit::commands::content_audit_notice_get,
            #[cfg(not(feature = "me"))]
            crate::sync::content_audit::commands::content_audit_notice_ack,
        ] $($rest!),*)
    };
}
