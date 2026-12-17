//! Security Gateway 各 HTTP 路由族的具体实现。
//!
//! 每个子模块只暴露 `pub(super) async fn` 给 [`super::build_router`] 装配，
//! 不直接外抛 axum handler；路径 / 方法字面量也只在 `build_router` 一处出现。
//! 例外是自带 `router()` 的路由族（如 MCP、CLI），由本文件的聚合函数只做 `merge` 后交给 `build_router`。

pub mod agent_output;
pub mod browser_tool;
pub mod cache_boundary;
pub mod cicd;
pub mod cli;
pub mod cloud_drive;
pub mod code_run;
pub mod context_cycle;
pub mod credential_lease;
pub mod exec_gates;
pub mod file;
pub mod file_remote;
pub mod health;
pub mod install_approval_gate;
pub mod install_approval_ticket;
pub mod issue;
pub mod issue_agent_routes;
pub mod issue_exec_gate;
// 登记点（me-strip [registry]）：外部审批、Agent 上下文包与查人建在外部任务平台上，只属于团队版
// （Q-604 乙），StablEdge Me 档不编；挂载处见 `issue_agent_routes`。
#[cfg(not(feature = "me"))]
pub mod issue_ext_context;
#[cfg(not(feature = "me"))]
pub mod issue_ext_decide;
pub mod issue_inbox;
pub mod issue_inbox_offers;
pub mod issue_inbox_summary;
#[cfg(not(feature = "me"))]
pub mod issue_person;
pub mod issue_session_origin;
pub mod keyring;
pub mod mcp;
pub mod mcp_install;
pub mod media_transcribe;
pub mod memory;
pub mod office;
pub mod office_agent_policy;
pub mod office_docx_approval;
pub mod office_version;
pub mod office_xlsx_range;
pub mod path_policy;
pub mod peer;
pub mod plugin_activation;
pub mod plugin_pack;
pub mod plugin_worker;
pub mod plugin_workspace;
pub mod project_instructions;
pub mod recall;
pub mod recall_status;
pub mod rule_proposal;
pub mod sandbox;
pub mod sandbox_branch;
pub mod scope;
pub mod scoped_read;
pub mod screenshot;
pub mod search;
pub mod search_throttle;
pub mod secret_env;
pub mod shell;
pub mod shell_remote;
pub mod skill_install;
pub mod skill_script;
pub mod subagent_activity;
pub mod subagent_idle;
pub mod subagent_report;
pub mod subagent_state;
pub mod team_role_experience;
pub mod team_role_memory;
pub mod team_task;
pub mod terminal;
pub mod theme;
pub mod web_research;
pub mod worktree;

/// 本地能力路由族聚合：MCP（`/secure/mcp/*`、`/secure/mcp/install/*`）、CLI（`/secure/cli/*`）、
/// 音视频转写（`/secure/media/transcribe`）与用户主题（`/secure/theme/*`），`build_router` 只 merge 一次。
pub(crate) fn local_ability_routers() -> axum::Router<super::SecurityState> {
    mcp::router()
        .merge(mcp_install::router())
        .merge(cli::router())
        .merge(media_transcribe::router())
        .merge(theme::router())
}

/// 自带 `router()` 的 Office 路由族聚合：Word 审批登记（`/secure/office/docx/approval`）
/// 与 Excel 按区间读（`/secure/office/xlsx/read_range`），`build_router` 只 merge 一次。
pub(crate) fn office_extra_routers() -> axum::Router<super::SecurityState> {
    office_docx_approval::router().merge(office_xlsx_range::router())
}
