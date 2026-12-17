//! Office version domain constants.

pub const OFFICE_VERSIONS_SUBDIR: &str = "office_versions";
pub const VERSION_SNAPSHOTS_SUBDIR: &str = "versions";
pub const VERSION_METADATA_SUBDIR: &str = "metadata";
pub const SNAPSHOT_FILE_EXT: &str = "bin";
pub const METADATA_FILE_EXT: &str = "json";
pub const DEFAULT_MAX_OFFICE_VERSIONS: usize = 20;
pub const MAX_SHELL_OFFICE_SCAN_FILES: usize = 200;

pub const EXT_DOCX: &str = "docx";
pub const EXT_XLSX: &str = "xlsx";
pub const EXT_PPTX: &str = "pptx";
pub const OFFICE_EXTENSIONS: [&str; 3] = [EXT_DOCX, EXT_XLSX, EXT_PPTX];
pub const SHELL_EXECUTE_TOOL_NAME: &str = "shell_execute";
pub const SHELL_OFFICE_WRITE_ACTION_NAME: &str = "shell Office write";
/// 恢复前快照的来源标识；前端按 `action_name` 显示「恢复前」。
pub const OFFICE_VERSION_TOOL_NAME: &str = "office_version";
pub const PRE_RESTORE_ACTION_NAME: &str = "pre_restore";
/// 写前基线：Agent 经 office-worker 第一次写（或用户在两次写之间手改过）前的原文件；
/// 前端按 `action_name` 显示「Agent 修改前」。裁剪时至少保留一份。
pub const PRE_WRITE_ACTION_NAME: &str = "pre_write";
/// 人工保存的版本作用域（与前端 `OFFICE_MANUAL_THREAD_ID` 一致）；人工保存不记写前基线。
pub const MANUAL_SAVE_THREAD_ID: &str = "office-manual";

pub const FNV_OFFSET: u64 = 0xcbf29ce484222325;
pub const FNV_PRIME: u64 = 0x00000100000001B3;
