//! 路由间共享的安全网关状态（从 `server/mod.rs` 拆出，方案 C 第 2 步）。

use crate::agent_browser::AgentBrowserState;
use crate::office_worker::OfficeWorkerManager;
use crate::security::{ApiKeyStore, FileSecurityGuard};
use crate::state::AccountScope;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32};
use std::sync::Arc;
use tokio::sync::RwLock;

/// 路由间共享的安全网关状态。
#[derive(Clone)]
pub struct SecurityState {
    pub fs_guard: Arc<RwLock<FileSecurityGuard>>,
    pub keyring: Arc<ApiKeyStore>,
    /// 与 `AppState` 共享的动态账号作用域。Gateway 每次操作必须重新取快照。
    pub account_scope: Arc<AccountScope>,
    /// Tauri 解析出的 resource 目录（含 bundled `python/` `node/` `git/`）。
    /// `shell_execute` 据此把内置 runtime 前置注入子进程 PATH（见 `crate::runtime_bin`）。
    pub resource_dir: PathBuf,
    /// Sidecar 自身运行期 PID（`0` = 未就绪 / 未知）。
    ///
    /// 与 [`crate::sidecar::SidecarManager`] **共享同一 `Arc`**：宿主 spawn
    /// Sidecar 后写入真实 PID，`stop` / `Drop` 时清零。`shell_execute` 据此判定
    /// 命令是否会终止承载本次对话的 Sidecar（见 [`super::shell_policy`]），避免写死 PID。
    pub sidecar_pid: Arc<AtomicU32>,
    /// Agent browser tool state shared with `browser_tab_*` commands（纯终端只有后台 Edge）。
    pub agent_browser: Arc<RwLock<AgentBrowserState>>,
    /// Host-owned Office worker. Security Gateway routes pass bytes/ChangeSet only.
    pub office_worker: Arc<OfficeWorkerManager>,
    /// 常驻 terminal session 管理器。与 [`crate::state::AppState`] 共享同一
    /// `Arc`：agent 经 Security Gateway 路由创建/读写/等待/关闭自己的 session，
    /// 前端经 Tauri command 操作用户 session 并展示两类 session。
    pub terminal: Arc<crate::terminal::TerminalSessionManager>,
    /// SSH 连接管理器（与 `AppState` 共享）。激活远程工作区时，`shell_execute`
    /// 的 oneshot 分流经其取会话在远端 exec；scope 查询读取远端 OS 缓存。
    pub remote: Arc<crate::remote::ConnectionManager>,
    /// Plugin Workspace iframe 的短期资源会话与资产校验服务。
    pub plugin_workspace: Arc<crate::plugin::workspace::PluginWorkspaceService>,
    /// 所有 Plugin/Agent Worker 调用的 Host Broker。
    pub worker_broker: Arc<crate::plugin_worker::HostWorkerBroker>,
    /// UI command 与 Sidecar Gateway 共用的 Skill 安装事务服务。
    pub skill_install: Arc<crate::security::skill_install::SkillInstallService>,
    /// Skill 脚本的 OS 沙箱执行与 builtin 临时授权服务。
    pub skill_script: Arc<crate::security::skill_script::SkillScriptService>,
    /// Sidecar 启动期注入的运行期 token（与 `PluginManager::broker_token()` 同一把
    /// `Arc`）；[`super::auth::require_security_token`] 对主端口全部路由强制校验。
    pub security_token: Arc<String>,
    /// 与 [`crate::state::AppState`] **共享同一 `Arc`**：thread 域写事务的串行锁。
    /// 这里的路由改的是同一张 `thread` 表，必须和 Tauri command 侧排同一条队。
    pub conversations_index_lock: Arc<tokio::sync::Mutex<()>>,
    /// 与 [`crate::state::AppState`] **共享同一 `Arc`**：宿主权威凭据 broker。
    /// Sidecar 经 `/secure/agent/credential-lease` 向它申请每次 DAB 调用的凭据。
    pub credential_broker: Arc<crate::credentials::CredentialBroker>,
    /// 与 AppState 共享；恢复/Reset 期间拒绝 Sidecar 的普通业务请求。
    pub maintenance_active: Arc<AtomicBool>,
    pub account_scope_write_lock: Arc<tokio::sync::RwLock<()>>,
    /// 与 AppState 共享：本地 MCP 子进程、审批票据与调用表的唯一持有者。
    pub mcp: Arc<crate::mcp::McpService>,
}

impl SecurityState {
    pub fn user_root(&self) -> PathBuf {
        gateway_user_root(&self.account_scope)
    }

    pub fn conversations_dir(&self) -> PathBuf {
        gateway_conversations_dir(&self.account_scope)
    }
}

pub(super) fn gateway_user_root(account_scope: &AccountScope) -> PathBuf {
    account_scope.user_root()
}

pub(super) fn gateway_conversations_dir(account_scope: &AccountScope) -> PathBuf {
    account_scope.conversations_dir()
}
