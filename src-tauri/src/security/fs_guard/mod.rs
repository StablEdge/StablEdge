use crate::security::error::SecurityError;
use crate::security::product_scope::{AllowlistRejection, ProductRootKind, ProductScope};
use crate::security::thread_scope::{ThreadScope, ThreadScopeResolver};
use crate::security::user_config::{AccessScope, UserConfig};
use std::collections::VecDeque;
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, BufReader};

/// 应用私有数据目录段。宿主自己的私有缓存挂在它下面，复用下面这道路径段拦截：
/// 文件工具读写、只读通道与命令文本一律拒绝。升级前的 Skill 运行快照缓存
/// `<user_root>/.stabledge/skill-snapshots`（Q-87）也在这里；Q-94 起新缓存挪到本机应用目录
/// `ss`，由产品目录保护（`DataRoot::protected_app_data_roots`）拦截。
/// 生产代码里只有 Windows 的旧缓存清理（`legacy_cache_root`）用它，别的系统只在单测里用。
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub const PRIVATE_DATA_DIR: &str = crate::product::PROJECT_DATA_DIR;
/// 私有目录段与项目标记名。其他形态的名字也拦：同一项目可能被两个形态先后打开
/// （与 `fs_watch::constants::APP_PRIVATE_DIRS` 同一份名单）。检索路由按它排除并兜底过滤。
pub(crate) const PRIVATE_DATA_COMPONENTS: &[&str] = &crate::product::ALL_PROJECT_PRIVATE_ENTRIES;
/// 私有目录中唯一允许 Agent 只读访问的子树（read / search / list），与 terminal
/// 日志落盘目录同源；写入仍一律拒绝。
const AGENT_READABLE_PRIVATE_SUBTREE: &[&str] = crate::terminal::constants::LOG_DIR_COMPONENTS;
pub const FILE_READ_MAX_BYTES: u64 = 8 * 1024 * 1024;
pub const FILE_READ_RANGE_MAX_BYTES: usize = 64 * 1024;
pub const FILE_READ_MAX_LINES: usize = 2_000;
pub const FILE_LIST_MAX_ENTRIES: usize = 5_000;
pub const FILE_LIST_MAX_DEPTH: usize = 32;
/// 宿主原子写的临时文件名前缀（同目录 `<前缀><随机>`）；文件监听按它忽略。
pub const ATOMIC_WRITE_TEMP_PREFIX: &str = ".~stabledge-";

/// 路径安全决策（系统级，非 prompt）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathDecision {
    /// 直接放行。
    Allow,
    /// 绝对禁止（系统/产品目录）。
    Deny,
    /// 灰区：需运行时用户同意（由 sidecar HITL 处理后再 grant）。
    Ask,
}

#[derive(Clone)]
pub struct FileSecurityGuard {
    /// 全局访问范围。单个对话可以另设（见 [`thread_access`]），判定一律走
    /// `access_scope_for_thread`，不直接读这个字段。
    access_scope: AccessScope,
    /// 受限模式的白名单与全局模式的系统禁区。两份都常备：用哪份由这次调用的生效值决定。
    allowed_paths: Vec<PathBuf>,
    blocked_paths: Vec<PathBuf>,
    /// 受保护产品目录的两级判定 + 用户白名单（见
    /// [`crate::security::product_scope`]）。与 `access_scope` 正交：硬保护
    /// 层在任何 scope 下都拦，软保护层只认用户显式白名单，不认 `full`。
    product_scope: ProductScope,
    workspace_paths: Vec<PathBuf>,
    projects_home: PathBuf,
    projects_home_configured: bool,
    active_workspace: Option<PathBuf>,
    /// 激活联调组（composite）时的全体成员根；随 workspace 运行时同步。
    /// Restricted 模式下并入 allowlist（草案 D5）。非联调激活时为空。
    active_composite_roots: Vec<PathBuf>,
    session_grants: Vec<PathBuf>,
    default_cwd: PathBuf,
    conversations_dir: PathBuf,
    /// 子代理隔离工作树根（`<user_root>/worktrees`）：与 `conversations_dir` 一样
    /// 位于应用数据目录内、却必须可读写。
    worktrees_dir: PathBuf,
    knowledge_base_path: PathBuf,
    user_root: PathBuf,
    /// 调用方传进来的账号目录原样（`user_root` 是归一化后的），查对话访问范围覆盖时用：
    /// 与命令侧 `AppState::user_root()` 逐字节相同，两边才共用同一份缓存。
    account_root: PathBuf,
    /// 插件创建模式（配置里的 `plugin_studio_enabled`）。开启期间放行插件安装
    /// 目录，dev 构建下额外放行源码仓库根——插件源码在正式版位于用户项目目录
    /// （本就不受产品保护），只有 dev 构建才落在仓库里。
    plugin_studio_enabled: bool,
    /// 配置里的 `agent_reads_user_terminal_logs`：关闭时 terminal 日志子树里只有
    /// Agent 自己命令的日志可见（见 [`terminal_log`]）。
    agent_reads_user_terminal_logs: bool,
    /// 远程工作区白名单：激活 SSH 工作区时为 `(profile_id, 远端项目根)`。
    /// 远端路径校验只对该根内的路径放行（SEC1）；本地路径校验不受影响。
    remote_scope: Option<(String, String)>,
    /// 激活 composite 中的 SSH 成员白名单。前端 `fs_*` 命令没有 thread_id，
    /// 因此按当前激活联调组在这里做多远端分流；Agent 网关仍按 thread scope。
    active_composite_remote_scopes: Vec<(String, String)>,
    /// 多窗口：其它工作区窗口各自项目的本地根 / SSH 作用域。只并入界面侧
    /// allowlist 与远端路由；主工作区、CWD 与 per-thread 解析不受影响。
    window_roots: Vec<PathBuf>,
    window_remote_scopes: Vec<(String, String)>,
    /// per-thread workspace scope 解析器（硬前置 D6）：带 thread_id 的
    /// CWD / 路径校验按 thread 绑定的 workspace 解析，多流并行不串台。
    /// `Arc` 共享缓存；workspace 状态变更时统一失效。
    thread_scopes: Arc<ThreadScopeResolver>,
}

pub mod browser;
mod decision;
mod io;
mod path;
mod product;
mod scope;
mod scope_bound;
pub mod terminal_log;
mod thread_access;

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, Copy)]
pub struct FileReadRangeOptions {
    pub offset: usize,
    pub limit: Option<usize>,
    pub max_bytes: usize,
    pub bounded: bool,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct FileReadResult {
    pub content: String,
    pub start_line: usize,
    pub returned_lines: usize,
    pub truncated: bool,
    pub next_offset: Option<usize>,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct FileEntry {
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct FileListResult {
    pub entries: Vec<FileEntry>,
    pub truncated: bool,
}
