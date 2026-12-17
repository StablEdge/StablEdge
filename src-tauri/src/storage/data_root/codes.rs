//! 数据根覆盖（e2e 临时数据目录）错误码，登记见 `docs/error-codes.md` §24。
//!
//! 两个码都发生在 Tauri 启动之前，不进 IPC envelope：`_REJECTED` 只写日志，
//! `_INVALID` 写 stderr 后以 [`E2E_DATA_DIR_INVALID_EXIT_CODE`] 退出进程。

/// 设了覆盖变量但当前构建不允许覆盖（release 构建 / release 渠道 / 非 dev 渠道且无 e2e 标记）：
/// 变量被忽略，继续使用正式数据根，只记一条 warn。
pub const E2E_DATA_DIR_REJECTED: &str = "E2E_DATA_DIR_REJECTED";
/// 允许覆盖，但变量值不可用（空、相对路径、上级目录不存在、目标是文件）：拒绝启动。
pub const E2E_DATA_DIR_INVALID: &str = "E2E_DATA_DIR_INVALID";
/// `E2E_DATA_DIR_INVALID` 时的进程退出码（sysexits `EX_CONFIG`）。
pub const E2E_DATA_DIR_INVALID_EXIT_CODE: i32 = 78;
