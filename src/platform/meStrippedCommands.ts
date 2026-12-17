/**
 * StablEdge Me 里宿主不注册的 IPC 命令（只写命令名）：`src-tauri/src/command_registry/*.rs` 里
 * 前一行是 `#[cfg(not(feature = "me"))]` 的条目。`invokeCommand` 在 Me 下见到这些名字直接拒绝，
 * 不发 IPC，宿主日志里也不会再出现「Command not found」（Me 问题清单 3.2）。
 *
 * 名单与 Rust 登记表一致由 `scripts/check-me-flavor-mirror.mjs`（`check:me`）核对：Rust 那边新剥一条命令，
 * 这里要跟着加。团队版不读这份名单。
 */

/**
 * 拒绝时 `CommandError.code` 的值。只由前端发出、宿主没有对应码，所以不进 `errorCodes.ts`
 * 那张与宿主逐条对齐的表。
 */
export const ME_COMMAND_STRIPPED = "ME_COMMAND_STRIPPED";

export const ME_STRIPPED_COMMANDS: ReadonlySet<string> = new Set([
  // command_registry/collab.rs：同事转发
  "colleague_share_create",
  "colleague_share_list",
  "colleague_share_get",
  "colleague_share_reply",
  "colleague_share_mark",
  "colleague_share_agent_request_status",
  "colleague_share_summary",
  "colleague_share_intake_submit",
  // command_registry/team_sync.rs：统一同步、消息中心、审批、内容合规
  "sync_activate",
  "sync_deactivate",
  "sync_reconnect",
  "sync_note_revisions",
  "sync_pull_now",
  "sync_status",
  "notifications_list",
  "notifications_mark",
  "notifications_read_all",
  "approval_get",
  "approval_decide",
  "notifications_context",
  "notifications_act",
  "content_audit_notice_get",
  "content_audit_notice_ack",
  // command_registry/skills.rs：企业 Skill、Skill 市场（3.12）
  "skill_enterprise_catalog",
  "skill_enterprise_sync",
  "skill_enterprise_installed",
  "skill_enterprise_install",
  "skill_enterprise_uninstall",
  "skill_enterprise_set_update_policy",
  "skill_enterprise_inventory_sync",
  "skill_enterprise_registrations",
  "skill_enterprise_publish",
  "skill_enterprise_delete",
  "skill_enterprise_detach",
  "skill_marketplace_browse",
  "skill_marketplace_install",
  "skill_marketplace_uninstall",
  // command_registry/agent.rs：UB 登录 / 改密 / 登出的受信设备转发（3.12）
  "credential_device_trust_op",
  // command_registry/app.rs：团队版账号会话存取与身份切换（commands/auth）
  "auth_save_session",
  "auth_load_session",
  "auth_clear_session",
  "auth_set_active_identity",
  "auth_apply_active_identity",
  "auth_clear_active_identity",
  // command_registry/issue.rs：同事派任务的动作与同步（经 UB 的 share，Q-604 乙）
  "issue_colleague_task_action",
  "issue_colleague_task_sync",
  // command_registry/issue.rs：任务双向同步与每任务同步路由（Q-604 乙）
  "issue_sync_platforms",
  "issue_sync_credentials_save",
  "issue_sync_disconnect",
  "issue_sync_verify",
  "issue_sync_targets",
  "issue_sync_work_item_types",
  "issue_sync_binding_save",
  "issue_sync_retry",
  "issue_sync_conflicts",
  "issue_sync_conflict_dismiss",
  "issue_sync_route_get",
  "issue_sync_route_set",
  // command_registry/issue.rs：外部任务平台的审批决定、来源开关与条目详情（Q-604 乙）
  "issue_ext_decide",
  "issue_ext_sources_status",
  "issue_ext_source_set_enabled",
  "issue_ext_source_refresh",
  "issue_ext_item_get",
]);
