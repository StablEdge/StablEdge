//! Security Gateway — 高权限操作的唯一入口（P7-5 物理拆分到目录形态）。
//!
//! 绑定 `127.0.0.1:{random_port}`，唯一的合法客户端是 Python sidecar
//! （`python/app/security_proxy/`），前端不直连。插件 iframe 资产另绑一个独立端口
//! （[`GatewayPorts::plugin_ui`]），路由表只有 [`PLUGIN_UI_ASSET_ROUTE`](plugin_ui::PLUGIN_UI_ASSET_ROUTE)，
//! 使插件 UI 的 origin 与 `/secure/*` 业务路由物理隔离。
//!
//! # 安全模型
//!
//! - **网络隔离**：仅 loopback，不对外暴露。
//! - **认证**：主端口全部路由（含 `/health` 与 fallback）经 [`auth::require_security_token`]
//!   校验 sidecar 运行期 token，缺失或不匹配一律 401；sidecar 侧由
//!   `security_proxy/client.py` 的共享 loopback client 统一带头。个别路由保留的
//!   二次校验只能调 [`auth::token_matches`]，不得再各自实现比较。
//! - **授权**：文件类路由委托 [`crate::security::FileSecurityGuard`]，keyring
//!   路由委托 [`crate::security::ApiKeyStore`]。结构化 Skill 脚本经 broker token、
//!   Registry/hash/path 复验后进入 [`crate::security::sandbox::SandboxExecutor`]；
//!   不回退到裸进程。
//! - 曾有的 `GET /serve-local-file`（任意绝对路径读、不经 `fs_guard`）已删除：
//!   前端与宿主内均无调用方。
//!
//! # 路由总览
//!
//! | 方法 | 路径 | 调用方 | 安全守卫 | 实现位置 |
//! |------|------|--------|----------|----------|
//! | POST | `/secure/file/read` | sidecar | `fs_guard` | [`routes::file`] |
//! | POST | `/secure/file/write` | sidecar | `fs_guard` | [`routes::file`] |
//! | POST | `/secure/file/list` | sidecar | `fs_guard` | [`routes::file`] |
//! | POST | `/secure/shell/execute` | sidecar | scope + blocklist | [`routes::shell`] |
//! | POST | `/secure/worktree/create` | sidecar | thread 绑定单个本地 git 项目 | [`routes::worktree`] |
//! | POST | `/secure/worktree/finish` | sidecar | 已登记的工作树作用域 | [`routes::worktree`] |
//! | POST | `/secure/cicd` | sidecar | thread 绑定单个本地 git 项目；写操作先经 sidecar 审批 | [`routes::cicd`] |
//! | POST | `/secure/sandbox/{acquire,dequeue,list}` | sidecar | thread 绑定单个本地 git 项目 | [`routes::sandbox`] |
//! | POST | `/secure/sandbox/{commit,release}` | sidecar | 本进程在用的沙箱作用域 | [`routes::sandbox`] |
//! | POST | `/secure/sandbox/gc` | sidecar | 只动空闲槽位 | [`routes::sandbox`] |
//! | POST | `/secure/sandbox/branch/{create,list,delete,merge}` | sidecar | 按 `(thread_id, name)` 查分支，对话间不可见 | [`routes::sandbox_branch`] |
//! | POST | `/secure/sandbox/apply` | sidecar | 只写分支记录里的 `base_root`，且它须在对话当前作用域内；`commit=true` 由 sidecar 审批 | [`routes::sandbox_branch`] |
//! | POST | `/secure/subagent-activity/{register,unregister}` | sidecar | 执行根由宿主解析，只在内存 | [`routes::subagent_activity`] |
//! | POST | `/secure/screenshot` | sidecar | 无额外守卫 | [`routes::screenshot`] |
//! | POST | `/secure/subagent-report/write` | sidecar | 宿主计算路径 + ID 段校验 + 大小上限 | [`routes::subagent_report`] |
//! | POST | `/secure/subagent-report/delete` | sidecar | 宿主计算路径 + ID 段校验；续跑失败删残留 | [`routes::subagent_report`] |
//! | POST | `/secure/subagent-report/save` | sidecar | 只存本对话的报告到项目 `docs/subagent-reports/`，写入走文件网关 + 改动缓存 | [`routes::subagent_report`] |
//! | POST | `/secure/subagent-idle` | sidecar | 空闲子代理实例 save/list/get/delete，压缩后 payload 上限 8 MiB（本路由单独放宽请求体），get 时从报告文件读回全文，2h 过期 | [`routes::subagent_idle`] |
//! | POST | `/secure/peer/send` | sidecar | 主对话给另一条可见对话发消息；发件方由 sidecar 按当前轮填写，校验可见性 / 正文 / 限流 | [`routes::peer`] |
//! | POST | `/secure/peer/reply` | sidecar | 只能回复发给本对话的消息、每条一次，hop 上限 16 | [`routes::peer`] |
//! | POST | `/secure/peer/create` | sidecar | Agent 新建普通对话并把任务作为首信投递；项目沿用发件对话，正文 / 标题限长同 peer；同处并入 `/secure/question/{ask,list,resolve}`（Agent 提问进问题表） | [`routes::peer`]、[`crate::thread_question::routes`] |
//! | POST | `/secure/schedule/{preview,create,list,delete}` | sidecar | 对话定时：调用对话由 sidecar 按当前轮填写，只能删本对话名下的项 | [`crate::task_sched::thread::routes`] |
//! | POST | `/secure/browser_tool/*` | sidecar | Host-managed embedded browser（薄转发） | [`routes::browser_tool`] |
//! | POST | `/secure/web_research/fetch` | sidecar | outbound_url + Host HTTP 读页（非浏览器） | [`routes::web_research`] |
//! | POST | `/secure/web_research/search` | sidecar | outbound_url + SERP HTML 解析（无 Search API） | [`routes::web_research`] |
//! | POST | `/secure/office/{pptx,docx,xlsx}/*` | sidecar | `fs_guard` + office-worker；xlsx/save 另加写前基线，xlsx/caps 只读 worker 能力位 | [`routes::office`] |
//! | GET  | `/secure/config/scope` | sidecar | 只读 | [`routes::scope`] |
//! | POST | `/secure/project-instructions/read` | sidecar 装配层 | thread/member/目标路径层级解析 | [`routes::project_instructions`] |
//! | POST | `/secure/cache-boundary/commit` | sidecar Coordinator | thread epoch CAS + 脱敏 snapshot | [`routes::cache_boundary`] |
//! | POST | `/secure/context-cycle/read` | sidecar 装配层 | 当前上下文周期的 system 快照 | [`routes::context_cycle`] |
//! | POST | `/secure/context-cycle/commit` | sidecar 装配层 | 周期编号 CAS + 大小上限 | [`routes::context_cycle`] |
//! | POST | `/secure/agent/credential-lease` | sidecar | broker token + 宿主权威凭据签发 | [`routes::credential_lease`] |
//! | POST | `/secure/keyring/get` | sidecar | `keyring` | [`routes::keyring`] |
//! | POST | `/secure/keyring/list` | sidecar | `keyring` | [`routes::keyring`] |
//! | POST | `/secure/memory/{read,append,duplicate}` | sidecar | 专用 memory 路由；写入进单写队列，`duplicate` 只读查重 | [`routes::memory`] |
//! | POST | `/secure/memory/thread/{list,append,update,forget}` | sidecar | token + 宿主认得的对话，免审批 | [`routes::memory::thread`] |
//! | POST | `/secure/team/role-memory` | sidecar | token + 角色属于该对话的团队 | [`routes::team_role_memory`] |
//! | POST | `/secure/team/task` | sidecar | token + 成员属于该对话的团队 | [`routes::team_task`] |
//! | POST | `/secure/issue` | sidecar | token + 任务派给调用方会话或其父对话 | [`routes::issue`] |
//! | POST | `/secure/issue/exec-gate`、`exec-gates`（批量） | sidecar | token；只读判定受任务约束的会话能否用间接执行工具 | [`routes::issue_exec_gate`]、[`routes::exec_gates`] |
//! | POST | `/secure/issue/inbox{,/summary}`、`person/lookup`、`ext/{decide,context}`、`session-origin` | sidecar | 各行守卫见子模块注释 | [`routes::issue_agent_routes`] |
//! | POST | `/secure/team/role-experience` | sidecar | token + 角色属于该对话的团队 | [`routes::team_role_experience`] |
//! | POST | `/secure/agent-output/record` | sidecar | token + `fs_guard` | [`routes::agent_output`] |
//! | POST | `/secure/plugin/workspace/action` | sidecar | broker token + capability | [`routes::plugin_workspace`] |
//! | GET | `/secure/plugin-ui/{token}/{*path}`（**plugin UI 端口**） | iframe | short-lived resource session | [`routes::plugin_workspace`] |
//! | GET | `/html-preview/{token}/{*path}`（**HTML 预览端口**） | 预览 iframe | 会话令牌 + Host + 文件所在目录 + 类型白名单 + `fs_guard` | [`crate::html_preview`] |
//! | POST | `/secure/mcp/{index,search,describe,call,cancel,progress}`、`install/{preview,commit}`、`/secure/cli/index` | sidecar | token；call 内宿主规则 + 一次性审批票据；install 一次性预览票据 + 安装审批卡；cli index 只读 | [`routes::mcp`]、[`routes::cli`] |
//! | POST | `/health` | sidecar | token | [`routes::health`] |
//!
//! 主端口所有行的守卫都隐含"token"（由中间件统一施加），表中只写路由自身的额外守卫。
//!
//! # 拆分纪律
//!
//! - 路径 / 方法字面量与拆分前**完全一致**，由 [`build_router`] 单点装配；
//! - DTO（`AgentOutputInfo` / `OpResult` / `FileWriteResponse`）归 [`types`]，
//!   多模块共用；
//! - `resolve_path_with_thread` 抽到 [`extractors`]，所有 file_* handler
//!   复用同一个 thread-aware path 解析路径；
//! - 各 `routes::*` 子模块只暴露 `pub(super) async fn` 给 [`build_router`]，不直接外抛；
//! - [`plugin_ui`] 放插件 UI 端口的形状常量（[`GatewayPorts`] /
//!   [`PLUGIN_UI_ASSET_ROUTE`](plugin_ui::PLUGIN_UI_ASSET_ROUTE)）与它唯一一条路由的 Router 装配；[`html_preview`] 同理。

pub mod auth;
mod body_limits;
pub mod extractors;
mod html_preview;
mod maintenance;
mod plugin_ui;
mod route_timeout;
pub mod routes;
pub mod shell_policy;
pub mod types;

use crate::agent_browser::AgentBrowserState;
use crate::office_worker::OfficeWorkerManager;
use crate::security::{ApiKeyStore, FileSecurityGuard};
use crate::state::AccountScope;
use axum::{routing::post, Router};
use body_limits::{file_write_body_limit, subagent_idle_body_limit};
#[cfg(test)]
use maintenance::maintenance_blocks_path;
use maintenance::reject_during_maintenance;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32};
use std::sync::Arc;
use tokio::sync::RwLock;

pub use plugin_ui::{GatewayPorts, PLUGIN_UI_ASSET_PREFIX};

// 路由间共享的安全网关状态在 gateway_state.rs（字段注释见那里）。
mod gateway_state;
pub use gateway_state::SecurityState;

/// Security Gateway HTTP 服务。
///
/// 由 [`crate::state::AppState::initialize`] 在应用启动时构造并 spawn。
pub struct SecurityServer {
    state: SecurityState,
}

impl SecurityServer {
    // 纯依赖装配构造器：各 Arc 资源由 AppState::initialize 注入，参数即资源清单，
    // 拆 builder 只会增加间接层而无实质收益。
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        fs_guard: Arc<RwLock<FileSecurityGuard>>,
        keyring: Arc<ApiKeyStore>,
        account_scope: Arc<AccountScope>,
        resource_dir: PathBuf,
        sidecar_pid: Arc<AtomicU32>,
        agent_browser: Arc<RwLock<AgentBrowserState>>,
        office_worker: Arc<OfficeWorkerManager>,
        terminal: Arc<crate::terminal::TerminalSessionManager>,
        remote: Arc<crate::remote::ConnectionManager>,
        plugin_workspace: Arc<crate::plugin::workspace::PluginWorkspaceService>,
        worker_broker: Arc<crate::plugin_worker::HostWorkerBroker>,
        skill_install: Arc<crate::security::skill_install::SkillInstallService>,
        skill_script: Arc<crate::security::skill_script::SkillScriptService>,
        security_token: Arc<String>,
        conversations_index_lock: Arc<tokio::sync::Mutex<()>>,
        credential_broker: Arc<crate::credentials::CredentialBroker>,
        maintenance_active: Arc<AtomicBool>,
        account_scope_write_lock: Arc<tokio::sync::RwLock<()>>,
        mcp: Arc<crate::mcp::McpService>,
    ) -> Self {
        Self {
            state: SecurityState {
                fs_guard,
                keyring,
                account_scope,
                resource_dir,
                sidecar_pid,
                agent_browser,
                office_worker,
                terminal,
                remote,
                plugin_workspace,
                worker_broker,
                skill_install,
                skill_script,
                security_token,
                conversations_index_lock,
                credential_broker,
                maintenance_active,
                account_scope_write_lock,
                mcp,
            },
        }
    }

    /// 同时拉起三个 listener（sidecar 路由表 / 插件 iframe 资产 / HTML 脚本预览资产，见 [`GatewayPorts`]）。
    /// 全部绑成功才发 `Ok(())`；任一失败即整体失败，不允许"网关起来了、插件 UI 没起来"的半状态当成就绪。
    pub async fn start_with_bind_signal(
        self,
        ports: GatewayPorts,
        bind_tx: tokio::sync::oneshot::Sender<Result<(), String>>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        self.start_inner(ports, Some(bind_tx)).await
    }

    async fn start_inner(
        self,
        ports: GatewayPorts,
        bind_tx: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let gateway = build_router(self.state.clone());
        let plugin_ui = plugin_ui::build_plugin_ui_router(self.state.clone(), ports.plugin_ui);

        let bound = async {
            let gateway_listener = plugin_ui::bind_loopback(ports.gateway).await?;
            let plugin_ui_listener = plugin_ui::bind_loopback(ports.plugin_ui).await?;
            let html_preview_listener = plugin_ui::bind_loopback(ports.html_preview).await?;
            Ok::<_, std::io::Error>((gateway_listener, plugin_ui_listener, html_preview_listener))
        }
        .await;
        let (gateway_listener, plugin_ui_listener, html_preview_listener) = match bound {
            Ok(listeners) => listeners,
            Err(e) => {
                if let Some(tx) = bind_tx {
                    let _ = tx.send(Err(e.to_string()));
                }
                return Err(Box::new(e));
            }
        };
        if let Some(tx) = bind_tx {
            let _ = tx.send(Ok(()));
        }
        tracing::info!(
            "Security Gateway HTTP server on 127.0.0.1:{} (plugin UI on 127.0.0.1:{})",
            ports.gateway,
            ports.plugin_ui
        );
        tokio::try_join!(
            axum::serve(gateway_listener, gateway),
            axum::serve(plugin_ui_listener, plugin_ui),
            html_preview::serve(html_preview_listener, self.state),
        )?;
        Ok(())
    }
}

/// 单点装配 Router——所有 HTTP path/method 字面量集中在此函数。
///
/// 拆分纪律：新增路由在此函数追加 `.route(...)`；整族路由由子模块 `router()` 装配后 `.merge`，
/// 须在 `exec_cap_route_tests` 的 `MERGED` 登记源码（`merged_subrouters_are_all_known` 把关）。
fn build_router(state: SecurityState) -> Router {
    let maintenance_state = (
        state.maintenance_active.clone(),
        state.account_scope_write_lock.clone(),
    );
    Router::new()
        .route("/secure/file/read", post(routes::file::file_read))
        // Axum 默认 JSON body 只有 2 MiB；技能二进制经 base64 后会膨胀约 4/3。
        // 仅放宽文件写路由，解码后的 20 MiB 上限仍由 handler 强制执行。
        .route(
            "/secure/file/write",
            post(routes::file::file_write).layer(file_write_body_limit()),
        )
        .route("/secure/file/list", post(routes::file::file_list))
        .route("/secure/search", post(routes::search::search))
        .route("/secure/shell/execute", post(routes::shell::shell_execute))
        .route(
            "/secure/secret-env/list",
            post(routes::secret_env::secret_env_list),
        )
        .route(
            "/secure/terminal/read",
            post(routes::terminal::terminal_read),
        )
        .route(
            "/secure/terminal/wait",
            post(routes::terminal::terminal_wait),
        )
        .route(
            "/secure/terminal/write",
            post(routes::terminal::terminal_write),
        )
        .route(
            "/secure/terminal/kill",
            post(routes::terminal::terminal_kill),
        )
        .route("/secure/office/pptx/save", post(routes::office::pptx_save))
        .route(
            "/secure/office/pptx/create",
            post(routes::office::pptx_create),
        )
        .route(
            "/secure/office/pptx/inspect",
            post(routes::office::pptx_inspect),
        )
        .route("/secure/office/docx/save", post(routes::office::docx_save))
        .route(
            "/secure/office/docx/create",
            post(routes::office::docx_create),
        )
        .route(
            "/secure/office/docx/inspect",
            post(routes::office::docx_inspect),
        )
        .route(
            "/secure/office/xlsx/inspect",
            post(routes::office::xlsx_inspect),
        )
        .route("/secure/office/xlsx/save", post(routes::office::xlsx_save))
        .route("/secure/office/xlsx/caps", post(routes::office::xlsx_caps))
        .route(
            "/secure/office/version/record",
            post(routes::office_version::office_version_record),
        )
        .route(
            "/secure/office/version/list",
            post(routes::office_version::office_version_list),
        )
        .route(
            "/secure/office/version/restore",
            post(routes::office_version::office_version_restore),
        )
        .route(
            "/secure/screenshot",
            post(routes::screenshot::screenshot_capture),
        )
        // 浏览器工具两种构建都挂：纯终端只有后台 Edge（见 `agent_browser` 模块文档）。
        .route(
            "/secure/browser_tool/open",
            post(routes::browser_tool::browser_tool_open),
        )
        .route(
            "/secure/browser_tool/navigate",
            post(routes::browser_tool::browser_tool_navigate),
        )
        .route(
            "/secure/browser_tool/click",
            post(routes::browser_tool::browser_tool_click),
        )
        .route(
            "/secure/browser_tool/type",
            post(routes::browser_tool::browser_tool_type),
        )
        .route(
            "/secure/browser_tool/press_key",
            post(routes::browser_tool::browser_tool_press_key),
        )
        .route(
            "/secure/browser_tool/scroll",
            post(routes::browser_tool::browser_tool_scroll),
        )
        .route(
            "/secure/browser_tool/text",
            post(routes::browser_tool::browser_tool_get_text),
        )
        .route(
            "/secure/browser_tool/js",
            post(routes::browser_tool::browser_tool_execute_js),
        )
        .route(
            "/secure/browser_tool/screenshot",
            post(routes::browser_tool::browser_tool_screenshot),
        )
        .route(
            "/secure/browser_tool/tabs",
            post(routes::browser_tool::browser_tool_tabs),
        )
        .route(
            "/secure/browser_tool/switch_tab",
            post(routes::browser_tool::browser_tool_switch_tab),
        )
        .route(
            "/secure/browser_tool/close_tab",
            post(routes::browser_tool::browser_tool_close_tab),
        )
        .route(
            "/secure/browser_tool/close",
            post(routes::browser_tool::browser_tool_close),
        )
        .route(
            "/secure/browser_tool/login_sharing",
            post(routes::browser_tool::browser_tool_login_sharing),
        )
        .route(
            "/secure/browser_tool/login_choice",
            post(routes::browser_tool::browser_tool_login_choice),
        )
        .route(
            "/secure/browser_tool/login",
            post(routes::browser_tool::browser_tool_login),
        )
        .route(
            "/secure/browser_tool/fill_generated_password",
            post(routes::browser_tool::browser_tool_fill_generated_password),
        )
        .route(
            "/secure/web_research/fetch",
            post(routes::web_research::web_research_fetch),
        )
        .route(
            "/secure/web_research/search",
            post(routes::web_research::web_research_search),
        )
        .route("/secure/config/scope", route_timeout::config_scope())
        .route("/secure/path/classify", route_timeout::path_classify())
        .route("/secure/path/grant", post(routes::path_policy::path_grant))
        .route("/secure/cicd", post(routes::cicd::cicd_agent))
        .route(
            "/secure/worktree/create",
            post(routes::worktree::worktree_create),
        )
        .route(
            "/secure/worktree/finish",
            post(routes::worktree::worktree_finish),
        )
        .merge(routes::subagent_report::router())
        .route(
            "/secure/sandbox/acquire",
            post(routes::sandbox::sandbox_acquire),
        )
        .route(
            "/secure/sandbox/dequeue",
            post(routes::sandbox::sandbox_dequeue),
        )
        .route(
            "/secure/sandbox/commit",
            post(routes::sandbox::sandbox_commit),
        )
        .route(
            "/secure/sandbox/release",
            post(routes::sandbox::sandbox_release),
        )
        .route("/secure/sandbox/list", post(routes::sandbox::sandbox_list))
        .route("/secure/sandbox/gc", post(routes::sandbox::sandbox_gc))
        .route(
            "/secure/sandbox/branch/create",
            post(routes::sandbox_branch::branch_create),
        )
        .route(
            "/secure/sandbox/branch/list",
            post(routes::sandbox_branch::branch_list),
        )
        .route(
            "/secure/sandbox/branch/delete",
            post(routes::sandbox_branch::branch_delete),
        )
        .route(
            "/secure/sandbox/branch/merge",
            post(routes::sandbox_branch::branch_merge),
        )
        .route("/secure/sandbox/apply", post(routes::sandbox_branch::apply))
        .route(
            "/secure/subagent-activity/register",
            post(routes::subagent_activity::register),
        )
        .route(
            "/secure/subagent-activity/unregister",
            post(routes::subagent_activity::unregister),
        )
        .route("/secure/keyring/get", post(routes::keyring::keyring_get))
        .route("/secure/keyring/list", post(routes::keyring::keyring_list))
        .route("/secure/memory/read", post(routes::memory::memory_read))
        .route("/secure/memory/append", post(routes::memory::memory_append))
        .route(
            "/secure/memory/duplicate",
            post(routes::memory::memory_duplicate),
        )
        .route("/secure/memory/search", post(routes::memory::memory_search))
        .route("/secure/memory/get", post(routes::memory::memory_get))
        .route("/secure/memory/update", post(routes::memory::memory_update))
        .route("/secure/memory/forget", post(routes::memory::memory_forget))
        .route(
            "/secure/memory/thread/list",
            post(routes::memory::thread::thread_memory_list),
        )
        .route(
            "/secure/memory/thread/append",
            post(routes::memory::thread::thread_memory_append),
        )
        .route(
            "/secure/memory/thread/update",
            post(routes::memory::thread::thread_memory_update),
        )
        .route(
            "/secure/memory/thread/forget",
            post(routes::memory::thread::thread_memory_forget),
        )
        .route(
            "/secure/rule-proposal/preview",
            post(routes::rule_proposal::preview),
        )
        .route(
            "/secure/rule-proposal/inspect",
            post(routes::rule_proposal::inspect),
        )
        .route(
            "/secure/rule-proposal/decide",
            post(routes::rule_proposal::decide),
        )
        .route(
            "/secure/rule-proposal/timeout",
            post(routes::rule_proposal::timeout),
        )
        .route(
            "/secure/cache-boundary/read",
            route_timeout::cache_boundary_read(),
        )
        .route(
            "/secure/cache-boundary/commit",
            post(routes::cache_boundary::commit_cache_boundary),
        )
        .route(
            "/secure/context-cycle/read",
            route_timeout::context_cycle_read(),
        )
        .route(
            "/secure/context-cycle/commit",
            post(routes::context_cycle::commit_context_cycle),
        )
        .route(
            "/secure/agent/credential-lease",
            post(routes::credential_lease::issue_credential_lease),
        )
        .route(
            "/secure/subagent-state",
            post(routes::subagent_state::subagent_state),
        )
        .route(
            "/secure/subagent-idle",
            post(routes::subagent_idle::subagent_idle).layer(subagent_idle_body_limit()),
        )
        .route(
            "/secure/team/role-memory",
            post(routes::team_role_memory::role_memory),
        )
        .route("/secure/team/task", post(routes::team_task::team_task))
        .route("/secure/issue", post(routes::issue::issue))
        .merge(routes::issue_agent_routes::router())
        .route(
            "/secure/issue/exec-gate",
            post(routes::issue_exec_gate::exec_gate),
        )
        .route("/secure/issue/exec-gates", post(routes::exec_gates::batch))
        .route("/secure/code/run", post(routes::code_run::code_run))
        .route(
            "/secure/team/role-experience",
            post(routes::team_role_experience::role_experience),
        )
        .route(
            "/secure/project-instructions/read",
            route_timeout::project_instructions_read(),
        )
        .route(
            crate::agent_output::constants::ROUTE_RECORD,
            post(routes::agent_output::record),
        )
        .route(
            "/secure/plugin/workspace/action",
            post(routes::plugin_workspace::plugin_workspace_action),
        )
        .route(
            "/secure/plugin/worker/invoke",
            post(routes::plugin_worker::invoke),
        )
        .route(
            "/secure/recall/conversation/search",
            post(routes::recall::conversation_search),
        )
        .route(
            "/secure/recall/conversation/get",
            post(routes::recall::conversation_get),
        )
        .merge(routes::peer::router().merge(crate::thread_question::routes::router()))
        .route("/secure/plugin/pack", post(routes::plugin_pack::pack))
        .merge(routes::skill_install::router().merge(routes::office_extra_routers()))
        .route(
            "/secure/skills/script/execute",
            post(routes::skill_script::execute),
        )
        .route(
            "/secure/skills/script/execute-sealed",
            post(routes::skill_script::execute_sealed),
        )
        .route(
            "/secure/skills/script/grant",
            post(routes::skill_script::grant),
        )
        .route(
            "/secure/skills/script/revoke",
            post(routes::skill_script::revoke),
        )
        .merge(routes::local_ability_routers().merge(routes::plugin_activation::router()))
        .route(
            "/secure/recall/conversation/status",
            post(routes::recall_status::conversation_status),
        )
        .merge(routes::cloud_drive::router().merge(crate::task_sched::thread::routes::router()))
        .route("/health", post(routes::health::health_check))
        // 全路由 token 校验：必须放在所有 `.route(...)` 之后、`with_state` 之前，这样每条路由（含 fallback）都在它后面；新增路由只能加在它上方。
        .layer(axum::middleware::from_fn_with_state(
            maintenance_state,
            reject_during_maintenance,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.security_token.clone(),
            auth::require_security_token,
        ))
        .with_state(state)
}

#[cfg(test)]
mod exec_cap_route_tests;
#[cfg(test)]
mod tests;
