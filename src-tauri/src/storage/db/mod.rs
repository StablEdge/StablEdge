//! SQLite 存储层：机器级 `system.db` + 每用户 `user.db`。

mod agent_output_schema;
mod archive_columns;
pub mod busy;
pub mod constants;
pub mod context_cycle;
pub mod conversation_fts_key;
mod credential_schema;
mod enterprise_skill_schema;
pub mod mcp_schema;
mod memory_kind_schema;
mod memory_schema;
pub mod migration;
mod migration_open;
pub mod migration_policy;
pub mod peer_message;
mod phase_a_schema;
pub mod phase_timing;
pub mod plugin_agent_run_schema;
mod plugin_permission_declined;
mod plugin_schema;
pub mod power_pack;
pub mod power_pack_schema;
mod quota_schema;
pub mod rule_proposal_schema;
mod schema_contract_verify;
mod schema_verified;
pub mod secret_env_group_schema;
pub mod sidebar_folder_schema;
pub mod skill_ability_link;
pub mod skill_bundle;
pub mod subagent_branch;
mod subagent_branch_v57;
pub mod subagent_idle;
pub(crate) mod subagent_lineage;
pub mod subagent_sandbox;
pub mod system_schema;
mod terminal_history_schema;
pub mod thread_content;
pub mod thread_content_diff;
pub mod thread_error_notice;
pub mod thread_link;
pub mod thread_link_context;
pub mod thread_memory;
pub mod thread_outbox;
pub mod thread_question;
pub mod thread_schedule;
pub mod turn_interrupt;
pub mod upgrade_backup;
pub mod upgrade_progress;
pub mod user_db_pool;
mod user_db_wal;
pub mod user_schema;
mod user_schema_contract;
pub mod workspace_member;
pub mod workspace_order;

pub use constants::*;
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use enterprise_skill_schema::RUNTIME_KEY_LEGACY_KEYRING_SLOTS;
pub use system_schema::open_system_db;
pub use user_schema::{
    open_user_db, open_user_db_copy, runtime_get, runtime_set, thread_workspace_binding,
    threads_in_workspace, workspace_get, workspace_list, workspace_rename,
    workspace_set_archived_at, workspace_set_kind_and_path, workspace_set_path,
    workspace_set_pinned, workspace_upsert, ThreadBinding, WorkspaceRow,
    RUNTIME_KEY_ACTIVE_WORKSPACE_UUID, RUNTIME_KEY_PROJECTS_HOME,
    RUNTIME_KEY_PROJECTS_HOME_CONFIGURED,
};
pub use workspace_member::{
    member_insert, members_delete_for_composite, members_list, WorkspaceMemberRow,
};
