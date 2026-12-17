//! `fs_watch` 域零魔法值常量（0.4.5 任务 34-4）。

#[cfg(feature = "gui")]
use std::time::Duration;

/// 宿主侧总开关（kill switch）。改成 `false` 后 `fs_watch_set_roots` 一律不建监听，
/// 前端回到 34-3 的切换校准 + 手动 / 聚焦刷新。
#[cfg(feature = "gui")]
pub const FS_WATCH_HOST_ENABLED: bool = true;

/// 运行期关闭监听的环境变量：值为 [`DISABLE_ENV_ON`] 时等同于把总开关置为 `false`，
/// 用于现场排障，不用重新打包。
#[cfg(feature = "gui")]
pub const DISABLE_ENV: &str = "STABLEDGE_DISABLE_FS_WATCH";
#[cfg(feature = "gui")]
pub const DISABLE_ENV_ON: &str = "1";

/// 去抖窗口：最后一个事件之后静默这么久才推送。保存一个文件常伴随 3~5 个原始事件
/// （写临时文件、改名、改属性），这个窗口足够把它们并成一批。
#[cfg(feature = "gui")]
pub const DEBOUNCE_WINDOW: Duration = Duration::from_millis(200);

/// 一批最长攒多久：持续写盘（构建、解压）时不能一直等静默，否则文件树永远不更新。
/// 验收要求外部改动 1 秒内反映到树上，这里留出前端读目录的余量。
#[cfg(feature = "gui")]
pub const MAX_BATCH_LATENCY: Duration = Duration::from_millis(600);

/// 一批里受影响目录超过这个数就不再逐个列出，改发 `overflow` 让前端整树校准一次。
#[cfg(feature = "gui")]
pub const MAX_DIRS_PER_BATCH: usize = 200;

/// 一批里最多列出多少个变更文件（`changed_files`）；再多就截断并置 `changed_files_overflow`，
/// 构建、解压时内存和 payload 体积都有上限。
#[cfg(feature = "gui")]
pub const MAX_CHANGED_FILES_PER_BATCH: usize = 200;

/// 单个窗口最多同时监听几个根（联调组按成员根计）。
#[cfg(feature = "gui")]
pub const MAX_ROOTS_PER_WINDOW: usize = 8;

/// 全部窗口合计最多几个监听根；超出的根不监听，前端按原方式刷新。
#[cfg(feature = "gui")]
pub const MAX_ROOTS_TOTAL: usize = 16;

/// 不论 `.gitignore` 怎么写都不看里面变化的目录名（精确匹配）。
pub const FIXED_IGNORED_DIRS: &[&str] = &[".git", "node_modules"];

/// 应用私有目录（工作区私有数据目录、项目标记，以及内部版对应的两个名字）。里面有
/// `.cache/terminal_log` 等持续追加的日志，与 `.git` 一样按固定目录对待：里面的任何变化
/// （含内容修改）都不出批，不进 `changed_files`；条目本身增删照常刷新父目录。
#[cfg(feature = "gui")]
pub const APP_PRIVATE_DIRS: &[&str] = &crate::product::ALL_PROJECT_PRIVATE_ENTRIES;

/// 目录名以此开头的一律忽略（`target/`、`target-codegen/` 等构建产物目录）。
#[cfg(feature = "gui")]
pub const FIXED_IGNORED_DIR_PREFIX: &str = "target";

/// 常见依赖 / 缓存目录（只认目录，任意层级）：不论有没有 `.gitignore`，都与 `node_modules`
/// 一样整条丢弃。用户工作区根常常没有 `.gitignore`，只靠规则时里面的写入全按普通文件上报
/// （名单为用户 11-09 拍板）。
pub const COMMON_FIXED_IGNORED_DIRS: &[&str] =
    &[".venv", "venv", "__pycache__", ".next", ".turbo", ".cache"];

/// 目录名以此开头的一律整条丢弃：临时工作树（`wt-*`），子代理在里面构建、改文件。
#[cfg(any(test, feature = "gui"))]
pub const WORKTREE_DIR_PREFIX: &str = "wt-";

/// 构建产物目录（只认目录，任意层级）：没有 `.gitignore` 也按「规则忽略」处理，等同隐含一条
/// `dist/`、`build/`。不并进固定目录：规则忽略目录里已有文件的内容修改仍要进 `changed_files`，
/// 构建产物的 HTML 预览靠它热刷新；增删改名照样丢弃。
pub const BUILD_OUTPUT_DIRS: &[&str] = &["dist", "build"];

/// 宿主原子写的临时文件前缀（单一来源在 fs_guard）：这类条目的任何事件都丢弃，
/// 替换完成时目标文件自身的事件照常上报。
#[cfg(feature = "gui")]
pub use crate::security::fs_guard::ATOMIC_WRITE_TEMP_PREFIX;

/// 项目根下的忽略规则文件；它变了要重建规则。
#[cfg(feature = "gui")]
pub const GITIGNORE_FILE: &str = ".gitignore";

/// 仓库本地排除规则（相对项目根）。
#[cfg(feature = "gui")]
pub const GIT_INFO_EXCLUDE: &[&str] = &[".git", "info", "exclude"];

/// 去抖线程名前缀（崩溃转储、性能分析里能认出来）。
#[cfg(feature = "gui")]
pub const WORKER_THREAD_NAME: &str = "fs-watch";

/// tracing target。
#[cfg(feature = "gui")]
pub const LOG_TARGET: &str = "fs_watch";
