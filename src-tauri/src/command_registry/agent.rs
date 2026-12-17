//! `agent` 领域命令注册（覆盖 `agent`, `credentials`, `peer_inbox`, `sidecar`, `subagent_branches`, `subagent_report_save`, `edit_session`, `edit_changes`, `memory_admin`, `secret_env`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! agent_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            // agent.rs（P1-1b Step 13：按语义拆 `agent_*` / `sidecar_*` 两域。
            // `agent_*` 负责会话 / 工具 / 模型 / 远端 thread 交互，错误码
            // AGENT_OP_FAILED；`sidecar_*` 负责 sidecar 生命周期邻近面，错误码
            // SIDECAR_OP_FAILED。`agent_threads_*` 加 `agent_` 前缀避开 Step 10
            // 本地持久化 `thread_*` 命名）
            // credential_*：宿主权威凭据 broker 的前端接口。登录后前端把会话移交
            // 宿主，此后 token 轮转只发生在宿主一侧（见 `commands::credentials`）。
            crate::commands::credentials::credential_session_install,
            crate::commands::credentials::credential_session_revoke,
            crate::commands::credentials::credential_company_switch,
            crate::commands::credentials::credential_session_get,
            crate::commands::credentials::credential_session_refresh,
            crate::commands::credentials::credential_token_ensure,
            // 受信设备转发的是 UB 登录 / 改密 / 登出，只属于团队版（StablEdge Me 3.12）
            #[cfg(not(feature = "me"))]
            crate::commands::device_trust::credential_device_trust_op,
            crate::commands::invite_join::credential_invite_op,
            crate::commands::agent::stream::agent_send_message,
            crate::commands::agent::abort::agent_abort_stream,
            crate::commands::agent::abort::agent_cancel_subagent,
            crate::commands::agent::workers::agent_workers_poll,
            crate::commands::agent::workers::agent_workers_claim,
            crate::commands::agent::workers::agent_workers_settle,
            crate::commands::agent::workers::agent_workers_cancel_compaction,
            crate::commands::agent::workers::agent_workers_steer,
            crate::commands::agent::workers::agent_workers_message,
            crate::commands::agent::steer::agent_thread_steer,
            crate::commands::peer_inbox::peer_inbox_claim,
            crate::commands::peer_inbox::peer_inbox_settle,
            crate::commands::peer_inbox::peer_inbox_pending,
            crate::commands::agent::abort::agent_active_streams,
            crate::commands::agent::hitl::agent_submit_tool_approval,
            crate::commands::agent::hitl::agent_submit_question_answer,
            crate::commands::agent::hitl::agent_submit_task_graph_operation_result,
            crate::commands::agent::models::agent_model_assignments_get,
            crate::commands::agent::models::agent_model_assignments_update,
            crate::commands::agent::models::agent_fallback_models_get,
            crate::commands::agent::models::agent_fallback_models_set,
            crate::commands::sidecar::sidecar_lifecycle_state,
            crate::commands::sidecar::sidecar_restart,
            crate::commands::sidecar::sidecar_restart_if_unknown,
            crate::commands::sidecar::sidecar_json_request,
            crate::commands::sidecar::sidecar_kb_upload,
            // edit 域（附件就地编辑会话授权 + .cache 改前副本还原）
            crate::commands::edit_session::edit_grant_path,
            crate::commands::edit_changes::edit_changes_list,
            crate::commands::edit_changes::edit_change_diff,
            crate::commands::edit_changes::edit_changes_keep,
            crate::commands::edit_changes::edit_change_set_baseline,
            crate::commands::edit_changes::edit_changes_undo,
            crate::commands::edit_changes::edit_changes_find_by_path,
            crate::commands::edit_changes::edit_batches_list,
            crate::commands::edit_changes::edit_batch_undo,
            crate::commands::subagent_branches::subagent_branch_list,
            crate::commands::subagent_branches::subagent_branch_diff,
            crate::commands::subagent_branches::subagent_branch_merge,
            crate::commands::subagent_branches::subagent_branch_delete,
            crate::commands::subagent_branches::subagent_integration_apply,
            crate::commands::subagent_branches::subagent_sandbox_usage,
            crate::commands::subagent_branches::subagent_sandbox_clear,
            crate::commands::subagent_branches::subagent_sandbox_policy_get,
            crate::commands::subagent_branches::subagent_sandbox_policy_set,
            crate::commands::subagent_branches::subagent_shadow_orphans_scan,
            crate::commands::subagent_branches::subagent_shadow_orphans_clean,
            crate::commands::subagent_report_save::subagent_report_save_to_project,
            crate::commands::secret_env::secret_env_list,
            crate::commands::secret_env::secret_env_set,
            crate::commands::secret_env::secret_env_delete,
            crate::commands::secret_env::secret_env_reveal,
            crate::commands::secret_env::secret_env_token_grant,
            crate::commands::secret_env_group::secret_env_group_rename,
            crate::commands::secret_env_group::secret_env_group_move,
            crate::commands::secret_env_group::secret_env_group_dissolve,
            crate::commands::secret_env_remote::secret_env_remote_hosts_list,
            crate::commands::secret_env_remote::secret_env_remote_grant,
            crate::commands::secret_env_remote::secret_env_remote_set_allowed,
            crate::commands::secret_env_remote::secret_env_remote_revoke,
            crate::commands::memory_admin::memory_list,
            crate::commands::memory_admin::memory_create,
            crate::commands::memory_admin::memory_update,
            crate::commands::memory_admin::memory_delete,
        ] $($rest!),*)
    };
}
