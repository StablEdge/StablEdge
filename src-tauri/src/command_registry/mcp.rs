//! `mcp` 领域命令注册（覆盖 `mcp`, `mcp_tools`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! mcp_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            // mcp 域（本地 MCP 设置页，28 条命令）
            crate::commands::mcp::mcp_list_servers,
            crate::commands::mcp::mcp_get_server,
            crate::commands::mcp::mcp_upsert_server,
            crate::commands::mcp::mcp_delete_server,
            crate::commands::mcp::mcp_set_enabled,
            crate::commands::mcp::mcp_preview_import,
            crate::commands::mcp::mcp_commit_import,
            crate::commands::mcp::mcp_trust_server,
            crate::commands::mcp::mcp_revoke_trust,
            crate::commands::mcp::mcp_test_connection,
            crate::commands::mcp::mcp_restart,
            crate::commands::mcp::mcp_stop,
            crate::commands::mcp_tools::mcp_list_tools,
            crate::commands::mcp_tools::mcp_set_tool_enabled,
            crate::commands::mcp_tools::mcp_accept_tool_changes,
            crate::commands::mcp_tools::mcp_allow_tools,
            crate::commands::mcp_tools::mcp_list_rules,
            crate::commands::mcp_tools::mcp_delete_rule,
            crate::commands::mcp_tools::mcp_reset_choices,
            crate::commands::mcp_tools::mcp_set_secret,
            crate::commands::mcp_tools::mcp_delete_secret,
            crate::commands::mcp_tools::mcp_save_credentials,
            crate::commands::mcp_tools::mcp_secret_status,
            crate::commands::mcp_tools::mcp_oauth_login,
            crate::commands::mcp_tools::mcp_oauth_logout,
            crate::commands::mcp_tools::mcp_oauth_status,
            crate::commands::mcp_tools::mcp_get_logs,
            crate::commands::mcp_tools::mcp_export_diagnostics,
        ] $($rest!),*)
    };
}
