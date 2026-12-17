//! 登记表引用的路由源码（`include_str!`）。路径相对本目录 `exec_cap_route_tables/`，
//! 比 `server/` 多一层 `../`：`SERVER` 必须是 `../mod.rs`（`server` 模块根），不是本目录的 `mod.rs`。

pub(in super::super) const SERVER: &str = include_str!("../mod.rs");
/// `routes` 模块根：路由族聚合函数（如 `local_ability_routers`）在这里。
pub(in super::super) const ROUTES_MOD: &str = include_str!("../routes/mod.rs");
pub(super) const SHELL: &str = include_str!("../routes/shell.rs");
pub(in super::super) const SHELL_PROFILE: &str = include_str!("../routes/shell/issue_profile.rs");
pub(super) const TERMINAL: &str = include_str!("../routes/terminal.rs");
pub(super) const BROWSER: &str = include_str!("../routes/browser_tool.rs");
pub(in super::super) const BROWSER_WRITE_GATE: &str =
    include_str!("../routes/browser_tool/write_gate.rs");
pub(in super::super) const BROWSER_EXEC_GATE: &str =
    include_str!("../routes/browser_tool/exec_gate.rs");
pub(in super::super) const WEB: &str = include_str!("../routes/web_research.rs");
pub(in super::super) const SKILL: &str = include_str!("../routes/skill_script.rs");
pub(in super::super) const WORKER: &str = include_str!("../routes/plugin_worker.rs");
pub(super) const WORKSPACE: &str = include_str!("../routes/plugin_workspace.rs");
/// `plugin_workspace_action` 把发动作分支委托给这里的 `invoke_action`，封顶守门在它里面。
pub(in super::super) const WORKSPACE_INVOKE: &str =
    include_str!("../routes/plugin_workspace/invoke_action.rs");
pub(super) const MCP: &str = include_str!("../routes/mcp.rs");
pub(super) const MCP_INSTALL: &str = include_str!("../routes/mcp_install.rs");
pub(in super::super) const CLI: &str = include_str!("../routes/cli.rs");
pub(super) const MEDIA_TRANSCRIBE: &str = include_str!("../routes/media_transcribe.rs");
pub(super) const THEME: &str = include_str!("../routes/theme.rs");
pub(super) const CODE_RUN: &str = include_str!("../routes/code_run.rs");
pub(in super::super) const EXEC_GATE: &str = include_str!("../routes/issue_exec_gate.rs");
