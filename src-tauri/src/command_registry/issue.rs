//! `issue` 领域命令注册（覆盖 `issue_store`, `issue_delivery`, `issue_sync`, `issue_intake`,
//! `issue_writeback`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! issue_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::issue_store::issue_policy_get,
            crate::commands::issue_store::issue_list,
            crate::commands::issue_store::issue_inbox,
            crate::commands::issue_store::issue_get,
            crate::commands::issue_store::issue_progress,
            crate::commands::issue_store::issue_create,
            crate::commands::issue_store::issue_reply,
            crate::commands::issue_store::issue_review,
            crate::commands::issue_store::issue_escalation_decide,
            crate::commands::issue_store::issue_stop,
            crate::commands::issue_store::issue_close,
            crate::commands::issue_store::issue_resume,
            crate::commands::issue_store::issue_delivery_retry,
            crate::commands::issue_self_start::issue_self_start,
            crate::commands::issue_self_start::issue_self_stop,
            crate::commands::issue_todo::issue_delete,
            crate::commands::issue_todo::issue_restore,
            crate::commands::issue_todo::issue_set_private,
            crate::commands::issue_colleague::issue_reassign,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_colleague_task::issue_colleague_task_action,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_colleague_task::issue_colleague_task_sync,
            crate::commands::issue_dispatch_records::issue_dispatch_records,
            crate::commands::issue_actor_names::issue_actor_names,
            crate::commands::issue_delivery::issue_delivery_claim,
            crate::commands::issue_delivery::issue_delivery_settle,
            crate::commands::issue_delivery::issue_delivery_pending,
            // 任务双向同步与每任务同步路由只属于团队版（StablEdge Me Q-604 乙）。
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_platforms,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_credentials_save,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_disconnect,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_verify,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_targets,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_work_item_types,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_binding_save,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_retry,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_conflicts,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync::issue_sync_conflict_dismiss,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync_route::issue_sync_route_get,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_sync_route::issue_sync_route_set,
            crate::commands::issue_exec_cap::issue_exec_cap_get,
            crate::commands::issue_exec_cap::issue_exec_cap_release,
            crate::commands::issue_exec_cap::issue_exec_cap_revoke,
            crate::commands::issue_exec_cap::issue_exec_cap_clear,
            crate::commands::issue_intake::issue_intake_list,
            crate::commands::issue_intake_voided::issue_intake_voided_list,
            crate::commands::issue_intake_judge::issue_intake_judge_retry,
            crate::commands::issue_intake_notify::issue_intake_notify_watch_set,
            crate::commands::issue_intake::issue_intake_accept,
            crate::commands::issue_intake::issue_intake_reject,
            crate::commands::issue_intake::issue_intake_reply_retry,
            crate::commands::issue_intake::issue_intake_receipts,
            crate::commands::issue_intake::issue_intake_settings_get,
            crate::commands::issue_intake::issue_intake_settings_save,
            crate::commands::issue_intake::issue_intake_poll_now,
            crate::commands::issue_intake_report::issue_intake_last_report,
            crate::commands::issue_intake::issue_intake_check,
            crate::commands::issue_writeback::issue_writeback_get,
            crate::commands::issue_writeback::issue_writeback_attention,
            crate::commands::issue_writeback::issue_writeback_open,
            crate::commands::issue_writeback::issue_writeback_send,
            crate::commands::issue_writeback::issue_writeback_skip,
            crate::commands::issue_writeback::issue_writeback_retry,
            // 外部任务平台的审批决定、来源开关与条目详情只属于团队版（Me 档恒回 0 的审计积压仍注册）。
            #[cfg(not(feature = "me"))]
            crate::commands::issue_ext_decide::issue_ext_decide,
            crate::commands::issue_ext_audit::issue_ext_audit_pending_count,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_ext_source::issue_ext_sources_status,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_ext_source::issue_ext_source_set_enabled,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_ext_source::issue_ext_source_refresh,
            #[cfg(not(feature = "me"))]
            crate::commands::issue_ext_source::issue_ext_item_get,
        ] $($rest!),*)
    };
}
