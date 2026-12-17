//! 任务域的集成测试：在临时目录里开真库，走完整读写路径。
//! 经 UB 的同事派任务（share）与它的接入测试只属于团队版（Q-604 乙），带 `cfg(not(feature = "me"))`。

mod agent_history_tests;
mod agent_inbox_brief_tests;
mod agent_inbox_summary_tests;
mod agent_inbox_tests;
#[cfg(feature = "gui")]
mod browser_read_gate_tests;
mod cli_install_external_approval_tests;
mod cli_install_origin_tests;
#[cfg(not(feature = "me"))]
mod colleague_accept_tests;
#[cfg(not(feature = "me"))]
mod colleague_act_tests;
mod colleague_data_tests;
mod colleague_fixtures;
#[cfg(not(feature = "me"))]
mod colleague_gone_tests;
#[cfg(not(feature = "me"))]
mod colleague_recall_tests;
#[cfg(not(feature = "me"))]
mod colleague_repair_tests;
#[cfg(not(feature = "me"))]
mod colleague_service_tests;
mod colleague_started_migration_tests;
mod colleague_started_tests;
mod commit_gate_tests;
#[cfg(all(feature = "gui", not(feature = "me")))]
mod connect_hub_keyring_tests;
#[cfg(all(feature = "gui", not(feature = "me")))]
mod connect_hub_legacy_token_tests;
#[cfg(all(feature = "gui", not(feature = "me")))]
mod connect_hub_tests;
mod dispatch_allowlist_tests;
mod ended_history_tests;
mod exec_cap_blank_thread_tests;
#[cfg(feature = "gui")]
mod exec_cap_browser_tests;
mod exec_cap_cache_tests;
mod exec_cap_choice_tests;
mod exec_cap_cli_install_tests;
mod exec_cap_origin_tests;
mod exec_cap_revoke_tests;
pub(super) mod exec_cap_tests;
// 外部任务平台（接入、比对、回写、审批、审计、查人）只属于团队版（Q-604 乙），Me 档不编。
#[cfg(not(feature = "me"))]
mod ext_audit_split_tests;
#[cfg(not(feature = "me"))]
mod ext_audit_upload_tests;
#[cfg(not(feature = "me"))]
mod ext_cli_adapter_tests;
#[cfg(not(feature = "me"))]
mod ext_cli_exec_tests;
#[cfg(not(feature = "me"))]
mod ext_cli_fixtures;
#[cfg(not(feature = "me"))]
mod ext_cli_gitlab_mr_tests;
#[cfg(not(feature = "me"))]
mod ext_cli_spec_tests;
#[cfg(not(feature = "me"))]
mod ext_cli_write_tests;
#[cfg(not(feature = "me"))]
mod ext_decide_fixtures;
#[cfg(not(feature = "me"))]
mod ext_decide_gate_tests;
#[cfg(not(feature = "me"))]
mod ext_decide_retry_tests;
#[cfg(not(feature = "me"))]
mod ext_decide_tests;
#[cfg(not(feature = "me"))]
mod ext_item_view_tests;
#[cfg(not(feature = "me"))]
mod ext_source_tests;
#[cfg(not(feature = "me"))]
mod ext_sync_compare_tests;
#[cfg(not(feature = "me"))]
mod ext_sync_fixtures;
#[cfg(not(feature = "me"))]
mod ext_sync_host_void_tests;
#[cfg(not(feature = "me"))]
mod ext_sync_reconcile_tests;
#[cfg(not(feature = "me"))]
mod ext_sync_schema_tests;
#[cfg(not(feature = "me"))]
mod ext_sync_self_actor_tests;
#[cfg(not(feature = "me"))]
mod ext_sync_stub;
#[cfg(not(feature = "me"))]
mod ext_sync_writeback_tests;
mod external_gate_tests;
mod fail_closed_tests;
/// `issues::sync` 的测试也用它建任务。
pub(super) mod fixtures;
mod followup_comments_tests;
#[cfg(not(feature = "me"))]
mod forge_credential_account_tests;
#[cfg(not(feature = "me"))]
mod forge_credential_tests;
#[cfg(not(feature = "me"))]
mod forge_credential_view_tests;
mod gate_batch_tests;
mod gate_lock_fixtures;
mod gate_read_tests;
mod gate_tests;
mod inbox_declined_back_tests;
mod inbox_handed_back_tests;
mod indirect_gate_tests;
mod intake_agent_decide_tests;
mod intake_agent_fixtures;
mod intake_agent_tests;
mod intake_channel_account_tests;
mod intake_channel_backfill_tests;
mod intake_channel_check_tests;
mod intake_channel_hook_tests;
mod intake_channel_reply_tests;
#[cfg(all(feature = "gui", not(feature = "me")))]
mod intake_colleague_guard_tests;
#[cfg(not(feature = "me"))]
mod intake_colleague_mandate_tests;
#[cfg(not(feature = "me"))]
mod intake_colleague_tests;
mod intake_fixtures;
mod intake_forge_check_tests;
mod intake_gate_tests;
#[cfg(not(feature = "me"))]
mod intake_handoff_tests;
mod intake_judge_retry_tests;
mod intake_judge_tests;
mod intake_notify_quiet_tests;
mod intake_poll_cred_tests;
mod intake_poll_tests;
mod intake_public_fixtures;
mod intake_public_flow_tests;
mod intake_public_followup_tests;
mod intake_public_gate_tests;
mod intake_queue_tests;
mod intake_receipt_auto_tests;
mod intake_receipt_retry_tests;
mod intake_row_columns_tests;
mod issue_type_tests;
mod lifecycle_tests;
mod links_tests;
mod mandate_tests;
mod mcp_install_origin_tests;
mod migration_tests;
mod one_shot_authority_tests;
mod one_shot_legacy_tests;
mod one_shot_long_tests;
mod one_shot_shell_tests;
mod one_shot_tests;
mod pending_item_golden_tests;
#[cfg(not(feature = "me"))]
mod person_lookup_tests;
mod progress_tests;
mod push_guard_git_tests;
mod push_guard_tests;
#[cfg(not(feature = "me"))]
mod readonly_action_guard_tests;
mod reassign_exec_cap_tests;
mod resume_tests;
mod self_start_migration_tests;
mod self_start_tests;
mod source_link_tests;
mod store_once_tests;
mod store_wal_tests;
#[cfg(not(feature = "me"))]
mod sync_cred_tests;
#[cfg(not(feature = "me"))]
mod sync_route_default_tests;
#[cfg(not(feature = "me"))]
mod sync_route_migration_tests;
mod terminal_gate_tests;
mod todo_meta_migration_tests;
mod untrusted_tests;
mod upgrade_snapshot_tests;
#[cfg(not(feature = "me"))]
mod writeback_cred_tests;
mod writeback_fixtures;
mod writeback_hook_tests;
mod writeback_migration_tests;
mod writeback_send_tests;
mod writeback_view_tests;
