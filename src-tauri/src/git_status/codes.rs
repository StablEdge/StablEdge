//! `git_status` 域的 `SerializableError.code` 常量（单一来源）。
//!
//! 与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.GIT_STATUS_*` 必须一一
//! 对齐（§五 单一来源）。仅"真异常"走错误码：路径越权 / 非法、git 执行异常、
//! 超时。`git 不存在` 与 `非 git 仓库` 是正常业务态（`is_repo = false`），
//! 不在此列。

/// 入参 `root` 不存在 / 不可 canonicalize。
pub const INVALID_ROOT: &str = "GIT_STATUS_INVALID_ROOT";

/// `root` 不在任何允许的工作区 / projects_home 边界内（越权）。
pub const PATH_NOT_ALLOWED: &str = "GIT_STATUS_PATH_NOT_ALLOWED";

/// 请求根上的 git 解析到了成员外层仓库，或成员根自身没有独立 `.git`。
pub const REPO_ROOT_MISMATCH: &str = "GIT_STATUS_REPO_ROOT_MISMATCH";

/// git 子进程执行异常（spawn 失败 / 非预期非零退出）。
pub const EXEC_FAILED: &str = "GIT_STATUS_EXEC_FAILED";

/// git 子进程超时（可重试）。
pub const TIMEOUT: &str = "GIT_STATUS_TIMEOUT";
