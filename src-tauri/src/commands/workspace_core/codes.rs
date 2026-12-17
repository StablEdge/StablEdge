//! 工作区命令的错误码。项目重定位的 7 个登记在 `docs/error-codes.md` §64（0.4.7）。

pub const WORKSPACE_OP_FAILED: &str = "WORKSPACE_OP_FAILED";
/// 联调组创建/成员声明非法（成员数、顺序、别名、类型等约束）。
pub const WORKSPACE_COMPOSITE_MEMBER_INVALID: &str = "WORKSPACE_COMPOSITE_MEMBER_INVALID";
/// 本地工作区不具备转换为联调组的条件（类型不对 / 候选不足）。
pub const WORKSPACE_CONVERT_NOT_ELIGIBLE: &str = "WORKSPACE_CONVERT_NOT_ELIGIBLE";

/// 重定位：期望的项目 uuid 不存在（可能已在别的窗口删除）。
pub const WORKSPACE_RELOCATE_TARGET_NOT_FOUND: &str = "WORKSPACE_RELOCATE_TARGET_NOT_FOUND";
/// 重定位：选的不是可访问的目录。
pub const WORKSPACE_RELOCATE_NOT_DIRECTORY: &str = "WORKSPACE_RELOCATE_NOT_DIRECTORY";
/// 重定位：只支持本地项目（SSH / 联调组不支持）。
pub const WORKSPACE_RELOCATE_KIND_UNSUPPORTED: &str = "WORKSPACE_RELOCATE_KIND_UNSUPPORTED";
/// 重定位：目录里的 `.sd` 属于别的项目；`details.markerUuid`、可选 `details.markerWorkspaceName`。
pub const WORKSPACE_RELOCATE_MARKER_MISMATCH: &str = "WORKSPACE_RELOCATE_MARKER_MISMATCH";
/// 重定位：目录已登记为别的项目；`details.conflictUuids`。
pub const WORKSPACE_RELOCATE_PATH_CLAIMED: &str = "WORKSPACE_RELOCATE_PATH_CLAIMED";
/// 重定位 / move：项目名下有对话正在运行（可重试）；`details.runningThreadIds`。
pub const WORKSPACE_RELOCATE_THREAD_RUNNING: &str = "WORKSPACE_RELOCATE_THREAD_RUNNING";
/// 重定位：预览之后目录或库状态变了，需要重新预览（可重试）。
pub const WORKSPACE_RELOCATE_PLAN_STALE: &str = "WORKSPACE_RELOCATE_PLAN_STALE";
