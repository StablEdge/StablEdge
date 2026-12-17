//! `state` 模块共享数据形状。
//!
//! 包含 [`AppState`] 与 [`ScopeIdentity`]（scope 推送 identity 形状）。
//! `AppState` 字段与 getter 放在这里，避免初始化编排文件再次膨胀为状态巨石。

use crate::agent_browser::AgentBrowserState;
use crate::office_worker::OfficeWorkerManager;
use crate::security::{ApiKeyStore, AuthManager, FileSecurityGuard, UserConfig};
use crate::sidecar::SidecarManager;
use crate::state::paths;
use crate::state::sidecar_lifecycle::SidecarLifecycle;
use crate::state::stream_abort::StreamRegistry;
use crate::state::{AccountScope, AccountScopePhase, AccountScopeToken};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use tokio::sync::RwLock;

pub struct AppState {
    /// 所有跨账号存活组件共享的当前账号作用域真值。
    pub account_scope: Arc<AccountScope>,
    /// 串行化完整的 teardown → rebind → sidecar restart 事务。
    pub account_scope_switch_lock: Arc<tokio::sync::Mutex<()>>,
    /// Compatibility write barrier for account-scoped commands not yet carrying an IPC token.
    pub account_scope_write_lock: Arc<tokio::sync::RwLock<()>>,
    /// 每次成功完成运行期作用域切换后单调递增，供前端触发用户态 remount。
    pub account_scope_revision: AtomicU64,
    /// `account_scope_revision` 的写门状态；切换一开始即冻结，失败时保持冻结。
    pub account_scope_phase: AtomicU8,
    /// 恢复/迁移等维护事务期间为 true；普通账号域写命令必须 fail closed。
    pub maintenance_active: Arc<AtomicBool>,
    pub fs_guard: Arc<RwLock<FileSecurityGuard>>,
    pub keyring: Arc<ApiKeyStore>,
    /// 第三方插件 OAuth 会话、PKCE pending flow 与透明刷新唯一权威。
    pub plugin_oauth: Arc<crate::plugin::oauth::PluginOAuthBroker>,
    pub auth: Arc<AuthManager>,
    pub user_config: Arc<RwLock<UserConfig>>,
    pub config_dir: PathBuf,
    /// Tauri resource dir（含 bundled python）；用于 workspace 切换时重算 venv。
    pub resource_dir: PathBuf,
    pub sidecar_generation: Arc<RwLock<Option<u64>>>,
    pub security_port: u16,
    /// 插件 iframe 资产端口，与 `security_port` 不同（见
    /// [`crate::security::server::GatewayPorts`]）。所有 iframe URL 只能拼这个端口。
    pub plugin_ui_port: u16,
    /// 宿主权威凭据 broker：所有 DAB 访问凭据的唯一签发方。
    ///
    /// 与 [`crate::security::server::SecurityState`] 共享同一 `Arc`——Sidecar 经
    /// Security Gateway 的租约路由申请凭据，宿主自身的 REST 调用直接调它。
    /// 设计背景见 [`crate::credentials`]。
    pub credential_broker: Arc<crate::credentials::CredentialBroker>,
    /// Host 权威 agent 流注册表，按 `thread_id` 互斥。
    ///
    /// 不同线程可并行；同线程只能有一个 slot。`stream_id` 反向索引用于精确
    /// 取消，tombstone 用于承接早于注册抵达的 Stop。
    pub stream_abort: Arc<RwLock<StreamRegistry>>,
    /// Agent browser tool state shared by Security Gateway routes and editor
    /// browser-tab commands. The sidecar never owns a WebView handle; it only
    /// addresses the Host-managed embedded browser through this state.
    /// 两种构建都有：纯终端宿主只有后台 Edge，没有内嵌浏览器标签。
    pub agent_browser: Arc<RwLock<AgentBrowserState>>,
    /// 常驻 Office worker（Node）管理器。只接收 bytes/ChangeSet，不持有文件权限。
    pub office_worker: Arc<OfficeWorkerManager>,
    /// 第三方插件唯一生命周期/进程/RPC 管理器。
    pub plugin_manager: Arc<crate::plugin::manager::PluginManager>,
    /// 独立全局 Worker 服务进程管理器。
    pub global_worker: Arc<crate::global_worker::GlobalWorkerManager>,
    /// Plugin/UI/Agent 访问 Worker 的唯一 Host Broker。
    pub worker_broker: Arc<crate::plugin_worker::HostWorkerBroker>,
    /// Host 权威插件调度器；UI 操作可用它立即唤醒到期任务。
    pub plugin_scheduler: Arc<crate::plugin_scheduler::PluginScheduler>,
    /// Host-owned SSE/WebSocket/webhook-relay connections for enabled plugins.
    pub plugin_events: Arc<crate::plugin_events::PluginEventService>,
    /// 系统唤醒后的 Surface 清理、常驻 Worker 恢复与 resume trigger 协调器。
    pub plugin_resume: Arc<crate::plugin_resume::PluginResumeCoordinator>,
    /// Host 托管的大模型运行时；模型、环境和进程均不进入插件沙箱。
    pub ai_runtime: Arc<crate::ai_runtime::AiRuntimeRegistry>,
    /// Plugin Workspace 资源会话与已签名静态资产读取边界。
    pub plugin_workspace: Arc<crate::plugin::workspace::PluginWorkspaceService>,
    /// Plugin Studio 的进程内会话授权；退出应用即随 AppState 丢弃。
    pub plugin_studio: Arc<crate::plugin_studio::PluginStudioService>,
    /// Host-owned connector policy/config consumer and sidecar lifecycle supervisor.
    pub channel: Arc<crate::channel::ChannelService>,
    /// Host 统一 Skill preview/commit/rescan 事务服务；UI command 与
    /// Sidecar Security Gateway 共用同一实例和一次性 token 表。
    pub skill_install: Arc<crate::security::skill_install::SkillInstallService>,
    /// sealed 企业 Skill 脚本的本地静态加密仓；与 `SkillScriptService` 共享同一 `Arc`。只属于团队版。
    #[cfg(not(feature = "me"))]
    pub enterprise_scripts: Arc<crate::enterprise_skills::scripts::ScriptVault>,
    /// Skill 脚本服务（与 `SecurityState` 共享）；reset / 账号切换的 teardown 用它放掉快照锁。
    pub skill_script: Arc<crate::security::skill_script::SkillScriptService>,
    /// 串行化 `conversations/index.json` 的 read-modify-write 周期。
    pub conversations_index_lock: Arc<tokio::sync::Mutex<()>>,
    /// 串行化 task 域写路径的"实体文件写入 + 索引写入"整体事务。
    pub task_index_lock: Arc<tokio::sync::Mutex<()>>,
    pub sidecar_manager: Arc<RwLock<Option<SidecarManager>>>,
    /// 串行化首次启动、手动重试与未来自动重试，避免并发 spawn 多个 sidecar。
    pub sidecar_lifecycle_lock: Arc<tokio::sync::Mutex<()>>,
    /// sidecar 生命周期状态机快照。
    pub sidecar_lifecycle: Arc<RwLock<SidecarLifecycle>>,
    /// Sidecar 自身运行期 PID holder（`0` = 未就绪 / 已退出）。
    ///
    /// **唯一来源**：`initialize` 创建后同时交给 [`crate::security::server::SecurityState`]
    /// 与 [`SidecarManager`]（经 [`crate::state::SidecarStartContext`]）共享同一 `Arc`。
    /// 用于 Security Gateway `shell_execute` 的 Sidecar 自保护判定（避免写死 PID）。
    pub sidecar_pid: Arc<AtomicU32>,
    /// 常驻 terminal session 管理器。与 [`crate::security::server::SecurityState`]
    /// 共享同一 `Arc`：agent 经 Security Gateway 路由控制自己的 session，前端
    /// 经 `commands::terminal` 创建用户 session / 读写 / 关闭并在工作区展示。
    pub terminal: Arc<crate::terminal::TerminalSessionManager>,
    /// 听写会话的唯一协调者（同一时间只开一路麦克风，在这里判定）；只在 `dictation` 特性下有。
    #[cfg(feature = "dictation")]
    pub voice_input: Arc<crate::commands::voice_input::VoiceInputManager>,
    /// SSH 远程项目连接管理器（每 profile 一条复用 russh 会话，懒连接 +
    /// 退避重连）。挂 `AppState` 使异步连接资源绑定应用生命周期（落地标准
    /// §8.1 第 4 条）；`commands::remote` 与 `fs_*` 分流、SSH 终端后端共享。
    pub remote: Arc<crate::remote::ConnectionManager>,
    /// 本地 MCP 服务（与 `SecurityState` 共享）：设置页命令与 sidecar 网关操作同一批子进程。
    pub mcp: Arc<crate::mcp::McpService>,
}

impl AppState {
    /// 原子读取当前账号作用域；同一次操作需要多个身份/路径值时应只取一次快照。
    pub fn account_scope_snapshot(&self) -> crate::state::AccountScopeSnapshot {
        self.account_scope.snapshot()
    }

    pub fn account_scope_phase(&self) -> AccountScopePhase {
        AccountScopePhase::from_u8(self.account_scope_phase.load(Ordering::Acquire))
    }

    pub fn maintenance_active(&self) -> bool {
        self.maintenance_active.load(Ordering::Acquire)
    }

    pub fn try_begin_maintenance(&self) -> bool {
        self.maintenance_active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub fn end_maintenance(&self) {
        self.maintenance_active.store(false, Ordering::Release);
    }

    /// 账号切换 teardown：停掉 Skill 安装事务，再放掉账号 `scope` 快照缓存上的锁（Q-87）。
    /// 快照缓存在 user_root 之外（Q-94），认领改名或复制旧根碰不到它，账号切换只放锁不删。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn stop_skill_runtime(&self, scope: &crate::state::AccountScopeSnapshot) {
        self.skill_install.stop_all().await;
        self.skill_script.release_snapshots(scope).await;
    }

    /// storage reset teardown：停掉 Skill 安装事务，再按 `<u8>` 放锁并删除当前账号的快照缓存
    /// （Q-94）。缓存不在 user_root 里，删除 user_root 带不走它，要单独清理。
    pub async fn purge_skill_runtime(&self) {
        self.skill_install.stop_all().await;
        let scope = self.account_scope_snapshot();
        self.skill_script.purge_snapshots(&scope).await;
    }

    /// 签发当前作用域 token。双读 phase/revision，避免与切换开始交错。
    pub fn issue_account_scope_token(&self) -> Option<AccountScopeToken> {
        if self.account_scope_phase() != AccountScopePhase::Idle {
            return None;
        }
        let generation = self.account_scope_revision.load(Ordering::Acquire);
        let snapshot = self.account_scope_snapshot();
        if self.account_scope_phase() != AccountScopePhase::Idle
            || generation != self.account_scope_revision.load(Ordering::Acquire)
        {
            return None;
        }
        Some(AccountScopeToken::from_snapshot(&snapshot, generation))
    }

    pub fn account_scope_token_is_current(&self, token: &AccountScopeToken) -> bool {
        self.account_scope_phase() == AccountScopePhase::Idle
            && token.matches(
                &self.account_scope_snapshot(),
                self.account_scope_revision.load(Ordering::Acquire),
            )
    }

    /// 当前账号 generation 下的浏览器子 WebView label。
    ///
    /// 切换期间拒绝签发，确保旧账号相同 tab id 永远不能命中新账号 WebView。
    pub fn browser_tab_label(&self, tab_id: &str) -> Option<String> {
        self.issue_account_scope_token().map(|token| {
            crate::ipc::constants::windows::browser_tab_label(token.generation, tab_id)
        })
    }

    /// 当前 tenant id（活动后端身份真值，未登录时为默认值）。
    pub fn tenant_id(&self) -> String {
        self.account_scope.snapshot().tenant_id
    }

    /// 当前账号 user_id（活动后端身份或未登录设备身份）。供 scope 推送使用。
    pub fn user_id(&self) -> String {
        self.account_scope.snapshot().user_id
    }

    /// 当前账号 user_hash（`user_id` 经 `user_id_to_hash` 派生）。
    pub fn user_hash(&self) -> String {
        self.account_scope.snapshot().user_hash
    }

    /// 当前用户容器根目录。
    pub fn user_root(&self) -> PathBuf {
        self.account_scope.user_root()
    }

    /// 当前用户会话目录（`{user_root}/conversations`）。
    pub fn conversations_dir(&self) -> PathBuf {
        self.account_scope.conversations_dir()
    }

    /// 用户容器内的 skills 物料根目录（`{user_root}/skills`）。
    pub fn skills_dir(&self) -> PathBuf {
        self.user_root().join(paths::SKILLS)
    }

    /// 用户容器内的自动化任务域根目录（`{user_root}/tasks`）。
    pub fn tasks_dir(&self) -> PathBuf {
        self.user_root().join(paths::TASKS)
    }

    /// Host 私有插件包根目录；不得下发给 Sidecar 或插件进程。
    ///
    /// 转发给 [`PluginManager`][crate::plugin::manager::PluginManager] 而不是
    /// 自己拼 `user_root`：manager 是这两个根的唯一持有者，各处独立推导会在
    /// 根路径可配置之后变成「写在新目录、读在老目录」。
    pub fn plugin_dir(&self) -> PathBuf {
        self.plugin_manager.plugin_root()
    }

    /// Host 私有插件运行数据根目录；不得下发给 Sidecar 或插件进程。
    pub fn plugin_data_dir(&self) -> PathBuf {
        self.plugin_manager.data_root()
    }

    /// 用户容器内多身份内嵌浏览器数据目录根（`{user_root}/browser_identities`）。
    /// 消费点：`commands::browser_identity`（增删身份时创建/删除子目录）与
    /// `commands::browser_tab::browser_tab_create`（按 `identity_id` 换算
    /// WebView2 `data_directory`）。
    pub fn browser_identities_dir(&self) -> PathBuf {
        self.user_root().join(paths::BROWSER_IDENTITIES)
    }
}

/// Scope 推送的 identity 形状（P4-1 引入，账号隔离切片接入 JWT 真值）。
///
/// `tenant_id` / `user_id` 已用于本地目录隔离并写入 sidecar 全局 config，但
/// sidecar 暂不以它们做 ABAC 权限决策；完整 tenant scoping 仍归 P11 后续。
#[derive(Debug, Clone)]
pub struct ScopeIdentity {
    pub tenant_id: String,
    pub user_id: String,
    pub department_id: Option<String>,
}

impl ScopeIdentity {
    /// 由 `AppState` getter 直接构造——`initialize_with_config_dir` 与所有
    /// 配置变更触发的补推都走这条路径，禁止业务模块自己 `tenant_id:
    /// "default".to_string()`。
    ///
    /// 通过 getter 而非字段直读：保留 [`AppState::tenant_id`] /
    /// [`AppState::user_id`] 的"唯一暴露点"语义，未来 P11 把 tenant /
    /// user 信源换成 JWT claim 时只需改 getter 内部一处。
    pub fn from_state(state: &AppState) -> Self {
        let scope = state.account_scope_snapshot();
        Self {
            tenant_id: scope.tenant_id,
            user_id: scope.user_id,
            department_id: None,
        }
    }
}
