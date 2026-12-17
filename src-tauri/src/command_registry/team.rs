//! `team` 领域命令注册（覆盖 `team_store`, `team_workspace`, `team_role_memory`, `team_task`, `team_role_library`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! team_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::team_store::team_policy_get,
            crate::commands::team_store::team_role_list,
            crate::commands::team_store::team_role_save,
            crate::commands::team_store::team_role_delete,
            crate::commands::team_store::team_list,
            crate::commands::team_store::team_save,
            crate::commands::team_store::team_delete,
            crate::commands::team_store::team_preset_seed_claim,
            crate::commands::team_store::team_conversation_list,
            crate::commands::team_store::team_conversation_bind,
            crate::commands::team_store::team_conversation_unbind,
            crate::commands::team_workspace::team_conversation_set_workspace,
            crate::commands::team_workspace::team_workspace_change_list,
            crate::commands::team_role_memory::team_role_memory_list,
            crate::commands::team_role_memory::team_role_memory_delete,
            crate::commands::team_task::team_task_list,
            crate::commands::team_task::team_lead_message,
            crate::commands::team_role_library::team_role_experience_list,
            crate::commands::team_role_library::team_role_experience_delete,
            crate::commands::team_role_library::team_role_knowledge_list,
            crate::commands::team_role_library::team_role_knowledge_import,
            crate::commands::team_role_library::team_role_knowledge_delete,
        ] $($rest!),*)
    };
}
