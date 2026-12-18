//! `storage` 领域命令注册（覆盖 `storage`, `storage_reset`, `launch_integrity`, `data_recovery`, `thread_memory`, `thread_error_notice`, `chat_outbox`, `thread_link`, `thread_question`, `thread_safety`, `folders`, `sync`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! storage_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            // storage_* 域（P1-1b Step 10 → P7-4 物理拆分到 commands/storage/）
            crate::commands::storage::admin::storage_user_config_get,
            crate::commands::storage::admin::storage_user_config_save,
            crate::commands::storage::admin::storage_directory_size,
            crate::commands::storage::admin::storage_overview,
            crate::commands::storage::admin::storage_migrate,
            // P4-4 隐藏重置入口（不进入正式 UI；详见
            // commands::storage_reset 模块文档）。
            crate::commands::storage_reset::storage_reset_current_user_data,
            crate::commands::storage_reset::storage_reset_preview,
            crate::commands::launch_integrity::storage_launch_integrity_status,
            crate::commands::launch_integrity::storage_launch_integrity_acknowledge,
            // 0.4.0 P0-2 数据找回：跨 identity scope 目录合并对话 / Skill / 任务
            crate::commands::data_recovery_commands::data_recovery_scan,
            crate::commands::data_recovery_commands::data_recovery_session_inspect,
            crate::commands::data_recovery_commands::data_recovery_session_approve,
            crate::commands::data_recovery_commands::data_recovery_session_apply,
            // thread_* 域（P1-1b Step 10 → P7-4 拆到 commands/storage/conversations.rs）
            crate::commands::storage::conversations::thread_list,
            crate::commands::storage::conversations::thread_create,
            crate::commands::storage::conversations::thread_update,
            crate::commands::storage::thread_workspace::thread_set_workspace,
            crate::commands::storage::thread_fork::thread_fork,
            crate::commands::storage::thread_promote::thread_promote_subagent,
            crate::commands::storage::thread_worktree::thread_worktree_list,
            crate::commands::storage::thread_worktree::thread_worktree_finish,
            crate::commands::storage::conversations::thread_delete,
            crate::commands::storage::thread_delete_core::thread_subagent_child_count,
            crate::commands::storage::thread_archive::thread_set_archived,
            crate::commands::storage::thread_archive::thread_purge,
            crate::commands::storage::conversations::thread_messages_load,
            crate::commands::storage::conversations::thread_messages_load_page,
            crate::commands::storage::thread_chunks::thread_messages_load_chunk,
            crate::commands::storage::thread_find::thread_find_page,
            crate::commands::storage::thread_find::thread_anchor_window,
            crate::commands::storage::conversations::thread_user_messages_list,
            crate::commands::storage::conversations::thread_messages_save,
            crate::commands::storage::conversations::thread_messages_patch,
            crate::commands::storage::conversations::thread_messages_backup,
            crate::commands::storage::thread_search::thread_search,
            crate::commands::thread_memory::thread_memory_list,
            crate::commands::thread_memory::thread_memory_update,
            crate::commands::thread_memory::thread_memory_delete,
            crate::commands::thread_error_notice::thread_error_notice_report,
            crate::commands::thread_error_notice::thread_error_notice_clear,
            crate::commands::thread_error_notice::thread_turn_interrupt_settle_stale,
            crate::commands::chat_outbox::chat_outbox_put,
            crate::commands::chat_outbox::chat_outbox_list,
            crate::commands::chat_outbox::chat_outbox_mark_failed,
            crate::commands::chat_outbox::chat_outbox_delete,
            crate::commands::thread_safety::thread_safety_set,
            crate::commands::thread_safety::thread_safety_snapshot,
            crate::commands::thread_safety::thread_safety_inherit,
            crate::commands::thread_safety::thread_safety_global_set,
            crate::commands::thread_safety::thread_safety_import,
            crate::commands::thread_safety::plugin_thread_activation_sync,
            crate::commands::thread_access_scope::thread_access_scope_set,
            crate::commands::thread_access_scope::thread_access_scope_snapshot,
            crate::commands::thread_access_scope::thread_access_scope_inherit,
            crate::commands::thread_link::thread_link_set,
            crate::commands::thread_link::thread_link_remove,
            crate::commands::thread_link::thread_link_remove_all,
            crate::commands::thread_link::thread_link_promote,
            crate::commands::thread_link::thread_link_reorder,
            crate::commands::thread_link::thread_link_list,
            // 侧栏分组（0.4.7，读写在 folders_core）
            crate::commands::folders::folders_list,
            crate::commands::folders::folders_create,
            crate::commands::folders::folders_update,
            crate::commands::folders::folders_delete,
            crate::commands::folders::folders_reorder,
            crate::commands::folders::folders_move_thread,
            crate::commands::folders::folders_import,
        ] $($rest!),*)
    };
}

/// storage 下半段。两段之间是登记点 `team_sync.rs`（统一同步、消息中心、审批、派发白名单），
/// 链里紧挨着排，生成绑定里的命令顺序与拆开前一致。
macro_rules! storage_tail_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::thread_question::thread_question_add,
            crate::commands::thread_question::thread_question_list,
            crate::commands::thread_question::thread_question_answer,
            crate::commands::thread_question::thread_question_answer_batch,
            crate::commands::thread_question::thread_question_void,
            crate::commands::thread_question::thread_question_claim,
            crate::commands::thread_question::thread_question_settle,
            crate::commands::thread_question::thread_question_card_settled,
            crate::commands::thread_question::thread_question_pending_all,
        ] $($rest!),*)
    };
}
