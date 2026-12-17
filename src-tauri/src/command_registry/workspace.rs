//! `workspace` 领域命令注册（覆盖 `workspace`, `workspace_search`, `remote`, `terminal`, `terminal_agent`, `project_rules`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! workspace_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::workspace::workspace_get_state,
            crate::commands::workspace::workspace_set_global,
            crate::commands::workspace::workspace_open,
            crate::commands::workspace::workspace_set_active,
            crate::commands::workspace::workspace_set_home,
            crate::commands::workspace::workspace_register_existing,
            crate::commands::workspace::workspace_integrity_report,
            crate::commands::workspace::workspace_reconcile_preview,
            crate::commands::workspace::workspace_relocate_preview,
            crate::commands::workspace::workspace_reconcile_confirm,
            crate::commands::workspace::workspace_register_remote,
            crate::commands::workspace::workspace_create_composite,
            crate::commands::workspace::workspace_composite_list_members,
            crate::commands::workspace::workspace_composite_replace_members,
            crate::commands::workspace::workspace_detect_nested_git,
            crate::commands::workspace::workspace_convert_to_composite,
            crate::commands::workspace::workspace_rename,
            crate::commands::workspace::workspace_set_pinned,
            crate::commands::workspace::workspace_set_archived,
            crate::commands::workspace::workspace_set_order,
            crate::commands::workspace::workspace_delete,
            crate::commands::workspace_search::search::workspace_search_start,
            crate::commands::workspace_search::replace::workspace_replace_preview,
            crate::commands::workspace_search::replace::workspace_replace_apply,
            // ssh_* 域：SSH 远程项目（连接配置 CRUD + 测试连接 + TOFU 信任 +
            // 远端目录浏览；业务下沉 src/remote/）
            crate::commands::remote::ssh_profile_list,
            crate::commands::remote::ssh_profile_save,
            crate::commands::remote::ssh_profile_delete,
            crate::commands::remote::ssh_test_connection,
            crate::commands::remote::ssh_test_connection_draft,
            crate::commands::remote::ssh_trust_host,
            crate::commands::remote::ssh_list_remote_dir,
            // terminal_* 域：工作区常驻 terminal session（agent + 用户两类）
            crate::commands::terminal::terminal_list,
            crate::commands::terminal::terminal_create,
            crate::commands::terminal::terminal_read,
            crate::commands::terminal::terminal_read_chunk,
            crate::commands::terminal::terminal_live_output_read,
            crate::commands::terminal::terminal_resize,
            crate::commands::terminal::terminal_write,
            crate::commands::terminal::terminal_kill,
            crate::commands::terminal_agent::terminal_close_agent_thread,
            crate::commands::terminal::terminal_history_record,
            crate::commands::terminal::terminal_history_list,
            crate::commands::terminal::terminal_history_clear,
            crate::commands::project_rules::project_rules_list,
            crate::commands::project_rules::project_rules_read,
            crate::commands::project_rules::project_rules_write,
        ] $($rest!),*)
    };
}
