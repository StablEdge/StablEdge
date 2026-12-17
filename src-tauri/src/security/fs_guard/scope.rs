//! `FileSecurityGuard` 的构造、配置与工作区 / 窗口 / 线程作用域状态。

use super::*;

impl FileSecurityGuard {
    pub fn new(config: &UserConfig, user_root: &Path, conversations_dir: &Path) -> Self {
        let _ = std::fs::create_dir_all(conversations_dir);
        let projects_home = crate::storage::paths_ext::default_projects_home();
        let mut guard = Self {
            access_scope: config.access_scope.clone(),
            allowed_paths: Vec::new(),
            blocked_paths: Vec::new(),
            product_scope: ProductScope::detect(),
            workspace_paths: Vec::new(),
            projects_home: Self::norm(&projects_home),
            projects_home_configured: false,
            active_workspace: None,
            active_composite_roots: Vec::new(),
            session_grants: Vec::new(),
            default_cwd: Self::norm(&projects_home),
            conversations_dir: Self::norm(conversations_dir),
            worktrees_dir: Self::norm(user_root).join(crate::state::paths::WORKTREES),
            knowledge_base_path: Self::norm(&config.knowledge_base_path),
            user_root: Self::norm(user_root),
            account_root: user_root.to_path_buf(),
            plugin_studio_enabled: false,
            agent_reads_user_terminal_logs: config.agent_reads_user_terminal_logs,
            remote_scope: None,
            active_composite_remote_scopes: Vec::new(),
            window_roots: Vec::new(),
            window_remote_scopes: Vec::new(),
            thread_scopes: Arc::new(ThreadScopeResolver::new(user_root)),
        };
        guard.apply_config(config, user_root);
        guard
    }

    pub fn reconfigure(&mut self, config: &UserConfig, user_root: &Path) {
        self.access_scope = config.access_scope.clone();
        self.knowledge_base_path = Self::norm(&config.knowledge_base_path);
        self.user_root = Self::norm(user_root);
        self.allowed_paths.clear();
        self.blocked_paths.clear();
        self.workspace_paths.clear();
        self.product_scope = ProductScope::detect();
        self.thread_scopes = Arc::new(ThreadScopeResolver::new(user_root));
        self.apply_config(config, user_root);
        self.default_cwd = Self::norm(&self.effective_cwd_path());
    }

    /// 从 `user.db` 运行时状态更新工作区 CWD 与 allowlist。
    pub fn set_workspace_runtime(
        &mut self,
        projects_home: PathBuf,
        active: Option<PathBuf>,
        projects_home_configured: bool,
    ) {
        self.projects_home = Self::norm(&projects_home);
        self.projects_home_configured = projects_home_configured;
        self.active_workspace = active.map(|p| Self::norm(&p));
        self.default_cwd = Self::norm(&self.effective_cwd_path());
        self.rebuild_allowed_paths();
        // workspace 状态变化（激活切换 / 删除 / 联调组变更）经此单点失效
        // per-thread scope 缓存。
        self.thread_scopes.invalidate_all();
    }

    /// 设置激活联调组的成员根集合（非联调激活时传空清除）。
    ///
    /// 与 [`Self::set_workspace_runtime`] 配套：激活 composite 时
    /// `active_workspace` = 排序第一项（兼容旧读取），成员根经此并入 allowlist。
    pub fn set_active_composite_roots(&mut self, roots: Vec<PathBuf>) {
        self.active_composite_roots = roots.iter().map(|p| Self::norm(p)).collect();
        self.rebuild_allowed_paths();
    }

    /// 设置 / 清除远程工作区白名单（激活 SSH 工作区时同步，SEC1）。
    pub fn set_remote_scope(&mut self, scope: Option<(String, String)>) {
        self.remote_scope = scope;
    }

    pub fn set_active_composite_remote_scopes(&mut self, scopes: Vec<(String, String)>) {
        self.active_composite_remote_scopes = scopes;
    }

    /// 设置其它窗口项目的附加作用域（见字段说明）。
    pub fn set_window_scopes(&mut self, roots: Vec<PathBuf>, remote: Vec<(String, String)>) {
        self.window_roots = roots.iter().map(|p| Self::norm(p)).collect();
        self.window_remote_scopes = remote;
        self.rebuild_allowed_paths();
    }

    pub fn active_remote_scopes(&self) -> impl Iterator<Item = &(String, String)> {
        self.remote_scope
            .iter()
            .chain(self.active_composite_remote_scopes.iter())
            .chain(self.window_remote_scopes.iter())
    }

    /// 当前远程工作区白名单 `(profile_id, 远端项目根)`。
    pub fn remote_scope(&self) -> Option<&(String, String)> {
        self.remote_scope.as_ref()
    }

    /// 用户同意灰区写入后，把目录加入本会话授权集。
    pub fn grant_session_path(&mut self, path: PathBuf) {
        let norm = Self::norm(&path);
        if !self.session_grants.iter().any(|p| p == &norm) {
            self.session_grants.push(norm);
            self.rebuild_allowed_paths();
        }
    }

    pub fn projects_home(&self) -> &Path {
        &self.projects_home
    }

    pub fn projects_home_configured(&self) -> bool {
        self.projects_home_configured
    }

    pub fn active_workspace(&self) -> Option<&Path> {
        self.active_workspace.as_deref()
    }

    pub(super) fn effective_cwd_path(&self) -> PathBuf {
        self.active_workspace
            .clone()
            .unwrap_or_else(|| self.projects_home.clone())
    }

    /// Agent 相对路径的 CWD（per-thread，硬前置 D6）。
    ///
    /// 带 `thread_id` 时按该 thread 绑定的 workspace 解析：单项目 → 项目根；
    /// 联调组 → 排序第一项（兼容）；全局对话 → Projects home；绑定未知（thread 行未落库 /
    /// 解析失败）→ Projects home，绝不借用其它对话的活动项目。不带 `thread_id`（前端终端等）沿用全局
    /// active workspace 语义。
    pub fn cwd_for_thread(&self, thread_id: Option<&str>) -> PathBuf {
        if self.active_workspace.is_none() && !self.projects_home_configured {
            return self.bound_root_or_user_root(thread_id, true);
        }
        self.cwd_path_for_thread(thread_id)
    }

    /// 对话作用域里的 CWD：在工作树里的对话仍报原项目根。只用于告诉 Agent 它在哪个项目
    /// （系统提示、作用域说明），执行用 [`Self::cwd_for_thread`]。
    pub fn logical_cwd_for_thread(&self, thread_id: Option<&str>) -> PathBuf {
        if self.active_workspace.is_none() && !self.projects_home_configured {
            return self.bound_root_or_user_root(thread_id, false);
        }
        self.scope_cwd_path(thread_id)
    }

    /// 纯解析版 per-thread CWD（不写盘），供路径校验的相对路径基准复用。
    /// 在工作树里的对话落到工作树里的项目目录。
    pub(super) fn cwd_path_for_thread(&self, thread_id: Option<&str>) -> PathBuf {
        if let Some(overlay) = thread_id.and_then(crate::git_worktree::session) {
            return Self::norm(&overlay.project_root);
        }
        self.scope_cwd_path(thread_id)
    }

    pub(super) fn scope_cwd_path(&self, thread_id: Option<&str>) -> PathBuf {
        if let Some(tid) = thread_id {
            match &*self.thread_scopes.resolve(tid) {
                ThreadScope::Local { root } => return Self::norm(root),
                scope @ ThreadScope::Composite { .. } => {
                    if let Some(first) = scope.default_local_root() {
                        return Self::norm(first);
                    }
                    // 排序第一项是 SSH 时，远端 CWD 由路由层使用 default_member
                    // 解析；本地侧只能落 projects_home，绝不能把 `/srv/...`
                    // 当成本机目录创建。
                    return self.projects_home.clone();
                }
                ThreadScope::Global | ThreadScope::Remote { .. } => {
                    // 全局对话与 SSH 对话的本地侧基准都是 Projects home
                    //（远端边界另由 remote_scope 约束）。
                    return self.projects_home.clone();
                }
                // 显式 thread 尚未落库或绑定解析失败时，不能回退进程级 active
                // workspace；多窗口下它可能属于另一条本地/SSH 对话。落到全局
                // projects_home，待前端完成 thread_create 后再按绑定重试。
                ThreadScope::Unknown => return self.projects_home.clone(),
            }
        }
        self.effective_cwd_path()
    }

    pub fn thread_scope_resolver(&self) -> Arc<ThreadScopeResolver> {
        Arc::clone(&self.thread_scopes)
    }

    /// 该 thread 在全局 allowlist 之外可访问的项目根（归一化）。
    pub(super) fn scope_extra_roots(&self, thread_id: Option<&str>) -> Vec<PathBuf> {
        let Some(tid) = thread_id else {
            return Vec::new();
        };
        let mut roots: Vec<PathBuf> = self
            .thread_scopes
            .resolve(tid)
            .local_roots()
            .iter()
            .map(|p| Self::norm(p))
            .collect();
        if let Some(overlay) = crate::git_worktree::session(tid) {
            roots.push(Self::norm(&overlay.project_root));
        }
        roots
    }

    /// 两份名单都重建，不看全局值：对话可以单独设成另一种访问范围，判定时按生效值取用。
    pub(super) fn rebuild_allowed_paths(&mut self) {
        self.blocked_paths = Self::system_blocked_paths();
        self.allowed_paths.clear();
        self.allowed_paths.push(self.knowledge_base_path.clone());
        self.allowed_paths.push(self.user_root.clone());
        if self.projects_home_configured {
            self.allowed_paths.push(self.projects_home.clone());
        }
        if let Some(ref ws) = self.active_workspace {
            self.allowed_paths.push(ws.clone());
        }
        self.allowed_paths
            .extend(self.active_composite_roots.clone());
        self.allowed_paths.extend(self.window_roots.clone());
        self.allowed_paths.extend(self.workspace_paths.clone());
        self.allowed_paths.extend(self.session_grants.clone());
    }

    pub(super) fn apply_config(&mut self, config: &UserConfig, user_root: &Path) {
        self.workspace_paths = config
            .workspace_paths
            .iter()
            .map(|p| Self::norm(p))
            .collect();
        self.knowledge_base_path = Self::norm(&config.knowledge_base_path);
        self.user_root = Self::norm(user_root);
        self.account_root = user_root.to_path_buf();
        self.worktrees_dir = self.user_root.join(crate::state::paths::WORKTREES);
        self.plugin_studio_enabled = config.plugin_studio_enabled;
        self.agent_reads_user_terminal_logs = config.agent_reads_user_terminal_logs;
        self.refresh_mode_grants();
        self.rebuild_allowed_paths();
    }

    /// 插件安装目录（`<user_root>/plugin`）。
    pub(super) fn plugin_install_root(&self) -> PathBuf {
        Self::norm(&self.user_root.join(crate::state::paths::PLUGIN))
    }

    /// 把插件创建模式的放行范围同步进 `ProductScope`。
    ///
    /// 走 `ProductScope` 的授予通道而不是在 [`Self::product_blocking_root`] 里提前
    /// 返回 `None`：提前返回会连硬保护一起绕过——dev 构建的 exe 目录就在源码仓库
    /// **之内**，放行仓库根等于放行 `target/debug/app.exe`。授予通道排在硬保护
    /// 判定之后，这条次序由 `ProductScope` 单点保证。
    pub(super) fn refresh_mode_grants(&mut self) {
        if !self.plugin_studio_enabled {
            self.product_scope.set_mode_grants(&[]);
            return;
        }
        let mut grants = vec![self.plugin_install_root()];
        if let Some(dev_root) = self.product_scope.dev_source_root() {
            grants.push(dev_root.to_path_buf());
        }
        self.product_scope.set_mode_grants(&grants);
    }

    #[cfg(target_os = "windows")]
    pub(super) fn system_blocked_paths() -> Vec<PathBuf> {
        let sys_drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
        vec![
            PathBuf::from(format!(r"{}\Windows", sys_drive)),
            PathBuf::from(format!(r"{}\Program Files", sys_drive)),
            PathBuf::from(format!(r"{}\Program Files (x86)", sys_drive)),
            PathBuf::from(format!(r"{}\ProgramData", sys_drive)),
            PathBuf::from(format!(r"{}\$Recycle.Bin", sys_drive)),
            PathBuf::from(format!(r"{}\System Volume Information", sys_drive)),
            PathBuf::from(format!(r"{}\Recovery", sys_drive)),
        ]
    }

    #[cfg(not(target_os = "windows"))]
    pub(super) fn system_blocked_paths() -> Vec<PathBuf> {
        vec![
            PathBuf::from("/bin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/boot"),
            PathBuf::from("/proc"),
            PathBuf::from("/sys"),
            PathBuf::from("/dev"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/usr/bin"),
        ]
    }

    /// 全局受限模式的白名单；全局是全局模式时为空。界面侧调用方不带对话，一律按全局。
    pub fn allowed_roots(&self) -> &[PathBuf] {
        self.allowed_roots_for_thread(None)
    }

    /// 当前实际生效的受保护产品目录（已扣除被模式授予整体覆盖的软保护根）。
    pub fn product_blocked(&self) -> Vec<&Path> {
        self.product_scope.effective_blocked_roots()
    }

    pub fn workspace_paths(&self) -> &[PathBuf] {
        &self.workspace_paths
    }

    pub fn default_cwd(&self) -> &Path {
        &self.default_cwd
    }
}
