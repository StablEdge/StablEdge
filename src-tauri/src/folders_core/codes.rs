//! 侧栏分组错误码（docs/error-codes.md §94）。图形版命令与终端桥原样返回；手机 ack 的映射在
//! `mobile::business::organize`，不在这里。

/// 名字 trim 后为空。
pub const FOLDER_NAME_INVALID: &str = "FOLDER_NAME_INVALID";
/// 这个项目已有 [`super::constants::MAX_FOLDERS_PER_WORKSPACE`] 个分组。
pub const FOLDER_LIMIT_EXCEEDED: &str = "FOLDER_LIMIT_EXCEEDED";
/// 分组、项目或对话不存在，或分组不在该项目里。
pub const FOLDER_NOT_FOUND: &str = "FOLDER_NOT_FOUND";
/// 全局对话（不属于任何项目）不能移入分组。
pub const FOLDER_THREAD_NOT_IN_PROJECT: &str = "FOLDER_THREAD_NOT_IN_PROJECT";
/// reorder 传了不属于该项目的 id，或同一个 id 出现了两次。
pub const FOLDER_REORDER_MISMATCH: &str = "FOLDER_REORDER_MISMATCH";
/// 旧数据导入的事务失败：已回滚、标记未写，前端保留旧键下次重试。
pub const FOLDER_IMPORT_FAILED: &str = "FOLDER_IMPORT_FAILED";
/// 读写 user.db 失败（导入以外的操作）；可重试。
pub const FOLDER_STORAGE_FAILED: &str = "FOLDER_STORAGE_FAILED";
