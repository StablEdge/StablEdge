//! `workspace_search` 域零魔法值常量（对应《工程化强制性要求》§1.2）。
//!
//! 搜索 / 替换的默认排除项、超时、上限等只在此定义一次；`commands/workspace_search`
//! 与 `security/server/routes/search.rs`（共享部分）均引用本文件。
//! 只有图形版（本地 / 远端 rg、替换、检索根解析）用到的常量只在 `gui` 下编。

use std::time::Duration;

/// 全局工作区（未选择具体项目、检索根落在 `projects_home`）的稳定标识。
///
/// 没有 workspace 记录可用，但并发注册表与替换 token 都需要一个稳定 key，
/// 故用此保留值代替真实 uuid；工作区 uuid 是随机串，不会与之冲突。
#[cfg(feature = "gui")]
pub const GLOBAL_WORKSPACE_UUID: &str = "__global__";

/// 检索模式：按文本内容检索。
#[cfg(feature = "gui")]
pub const MODE_CONTENT: &str = "content";
/// 检索模式：按文件名检索。
pub const MODE_FILES: &str = "files";

/// 结果状态：全部返回，未截断。
pub const STATUS_OK: &str = "ok";
/// 结果状态：因命中/文件/超时上限被截断。
pub const STATUS_TRUNCATED: &str = "truncated";
/// 结果状态：被后续同工作区新检索或显式 cancel 取消。
pub const STATUS_CANCELLED: &str = "cancelled";

/// 应用替换单文件结果：成功写入。
#[cfg(feature = "gui")]
pub const APPLY_STATUS_OK: &str = "ok";
/// 应用替换单文件结果：预览后内容/mtime 已变化，跳过。
#[cfg(feature = "gui")]
pub const APPLY_STATUS_CONFLICT: &str = "conflict";
/// 应用替换单文件结果：写入过程失败。
#[cfg(feature = "gui")]
pub const APPLY_STATUS_ERROR: &str = "error";

/// 默认排除目录 / 文件（gitignore 风格 basename 匹配，递归生效）。
pub const DEFAULT_EXCLUDES: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "target",
    ".sd",
    ".stabledge",
];

/// 每次检索默认返回的匹配上限。
pub const DEFAULT_LIMIT: u32 = 200;
/// 检索匹配数硬上限（无论前端传入多大都会被夹到此值）。
pub const MAX_LIMIT: u32 = 1000;
/// 上下文行数硬上限。
#[cfg(feature = "gui")]
pub const MAX_CONTEXT: u32 = 5;

/// 单进程 ripgrep 检索超时（秒）；超时按 `truncated` 处理（已产出的部分结果仍返回）。
#[cfg(feature = "gui")]
pub const SEARCH_TIMEOUT: Duration = Duration::from_secs(30);
/// ripgrep 单文件命中数保护上限（`--max-count`），防止单文件命中过多拖垮聚合。
#[cfg(feature = "gui")]
pub const MAX_MATCHES_PER_FILE: u32 = 500;
/// 一次检索最多聚合的文件数（超过即截断）。
pub const MAX_FILES: usize = 2000;
/// 预览文本单行最大字符数，超出截断。
pub const PREVIEW_LINE_MAX_CHARS: usize = 500;

/// SFTP 兜底遍历（无远端 rg 时）：最多访问的目录数。
pub const SFTP_WALK_MAX_DIRS: usize = 5_000;
/// SFTP 兜底遍历：最多访问的文件数。
pub const SFTP_WALK_MAX_FILES: usize = 5_000;
/// SFTP 兜底遍历：单文件读入内存做内容检索的字节上限，超过跳过该文件。
pub const SFTP_WALK_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// SFTP 兜底遍历整体超时。
pub const SFTP_WALK_TIMEOUT: Duration = Duration::from_secs(45);

/// 远端探测 `rg` 是否存在的超时。
#[cfg(feature = "gui")]
pub const REMOTE_RG_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
/// 远端 rg 命令执行整体超时（在 `remote::exec` 一次性收集模型下作为外层保护）。
#[cfg(feature = "gui")]
pub const REMOTE_SEARCH_TIMEOUT: Duration = Duration::from_secs(30);

/// 替换预览 token 的存活时长（毫秒）：短期有效，过期需重新预览。
#[cfg(feature = "gui")]
pub const REPLACE_TOKEN_TTL_MS: i64 = 5 * 60 * 1000;
/// 一次替换预览/应用最多涉及的文件数。
#[cfg(feature = "gui")]
pub const REPLACE_MAX_FILES: usize = 500;
/// 受限正则替换引擎：单文件命中数上限，超过判定该文件为"过大匹配"直接报错跳过。
#[cfg(feature = "gui")]
pub const REPLACE_MAX_HITS_PER_FILE: usize = 5_000;
/// 替换预览：单文件读入内存的字节上限。
#[cfg(feature = "gui")]
pub const REPLACE_MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// 替换预览：返回给前端的 diff 行数上限（每文件），避免超大 payload。
#[cfg(feature = "gui")]
pub const REPLACE_PREVIEW_DIFF_MAX_LINES: usize = 40;
