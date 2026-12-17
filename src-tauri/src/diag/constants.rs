//! 日志打包与环境信息的常量单一定义点。

const MIB: u64 = 1024 * 1024;

/// 打包内容（脱敏后、压缩前）总字节上限；超出后其余文件只登记在 manifest 的 skipped。
pub const BUNDLE_MAX_TOTAL_BYTES: u64 = 32 * MIB;
/// 单个日志文件最多收录的尾部字节数（滚动日志单文件 5 MiB，留余量）。
pub const BUNDLE_MAX_FILE_BYTES: u64 = 8 * MIB;
/// 收录的日志文件数上限（不含 environment.json / manifest.json）。
pub const BUNDLE_MAX_FILES: usize = 16;
/// 收录最近几份 crash 报告。
pub const BUNDLE_MAX_CRASH_REPORTS: usize = 5;
/// 收录最近几条退出记录。
pub const BUNDLE_MAX_EXIT_RECORDS: usize = 20;

/// sidecar 日志名；与 `python/app/logging_constants.py` 的 `LOG_FILE_NAME` 一致。
pub const SIDECAR_LOG_FILE: &str = "sidecar.log";
/// sidecar 滚动备份名（`LOG_BACKUP_COUNT = 1` → `.1`）。
pub const SIDECAR_LOG_ROTATED_FILE: &str = "sidecar.log.1";

/// zip 内目录与固定条目名。
pub const ZIP_DIR_LOGS: &str = "logs";
pub const ZIP_DIR_CRASH: &str = "crash";
pub const ENTRY_ENVIRONMENT: &str = "environment.json";
pub const ENTRY_MANIFEST: &str = "manifest.json";
/// 插件工作室预览残留摘要（Q457 8-7）的包内条目名。
pub const ENTRY_STUDIO_PREVIEW_RESIDUE: &str = "plugin-studio-preview-residue.json";

/// 预览残留摘要的状态取值与说明（诊断包内容，不是界面文案）。
pub const RESIDUE_STATUS_PENDING: &str = "pending";
pub const RESIDUE_STATUS_NONE: &str = "none";
pub const RESIDUE_STATUS_READ_FAILED: &str = "read_failed";
pub const RESIDUE_SUMMARY_PENDING: &str = "有预览残留待清";
pub const RESIDUE_SUMMARY_NONE: &str = "无";
pub const RESIDUE_SUMMARY_READ_FAILED: &str = "读取失败";
/// 步骤名只收 snake_case 固定名：单个步骤名的字节上限与收录条数上限，防被改坏的标记带出别的内容。
pub const RESIDUE_STEP_NAME_MAX_BYTES: usize = 64;
pub const RESIDUE_MAX_STEPS: usize = 16;

/// 防御性排除：即使将来有人把这些文件放进日志目录，也绝不收录。
pub const EXCLUDED_EXTENSIONS: [&str; 4] = ["db", "sqlite", "db-wal", "db-shm"];
/// 日志目录下绝不读取的子目录（模型请求记录 / system prompt 转储含对话内容）。
pub const EXCLUDED_DIRS: [&str; 2] = ["llm-captures", "system-prompts"];

/// 保存对话框默认文件名 `stabledge-logs-<本地时间>.zip`。
pub const BUNDLE_FILE_PREFIX: &str = "stabledge-logs-";
pub const BUNDLE_FILE_STAMP_FORMAT: &str = "%Y%m%d-%H%M%S";
pub const BUNDLE_EXTENSION: &str = "zip";
/// 保存对话框的文件类型过滤器名称。
pub const BUNDLE_FILTER_NAME: &str = "ZIP";
/// 写入中的临时文件后缀，写完 rename 为目标文件。
pub const BUNDLE_PARTIAL_SUFFIX: &str = ".partial";
/// 终端桥与 `stabledge-host --log-bundle` 没给目录时，日志包放在日志目录下的这个子目录。
pub const BUNDLE_DEFAULT_SUBDIR: &str = "bundles";
/// 纯终端宿主没有 Tauri package info：`environment.json` 的 `product_name` 记这个名字。
pub const TERMINAL_HOST_PRODUCT_NAME: &str = "stabledge-host";

/// 脱敏占位。
pub const REDACTED: &str = "[REDACTED]";
pub const USER_PLACEHOLDER: &str = "[USER]";

/// Windows 11 的首个 build 号（此前为 Windows 10）。
pub const WINDOWS_11_FIRST_BUILD: u32 = 22000;
pub const OS_NAME_WINDOWS_10: &str = "Windows 10";
pub const OS_NAME_WINDOWS_11: &str = "Windows 11";
pub const OS_NAME_WINDOWS_SERVER: &str = "Windows Server";
/// macOS 专用：只有 `env::os_info` 的 `cfg(target_os = "macos")` 分支使用，cfg 与使用方保持一致。
#[cfg(target_os = "macos")]
pub const OS_NAME_MACOS: &str = "macOS";
/// macOS 版本号来源。
#[cfg(target_os = "macos")]
pub const MACOS_VERSION_PLIST: &str = "/System/Library/CoreServices/SystemVersion.plist";
#[cfg(target_os = "macos")]
pub const MACOS_PRODUCT_VERSION_KEY: &str = "ProductVersion";
