#[cfg(not(feature = "me"))]
use crate::enterprise_skills::scripts::ScriptVaultError;
use crate::security::sandbox::SandboxError;

/// 防重放命中的稳定码（与团队版防重放账本同值；Me 没有 sealed 路径，不会出现）。
#[cfg(feature = "me")]
const CODE_REPLAYED: &str = "SKILL_TOOL_REPLAYED";

#[derive(Debug, thiserror::Error)]
pub enum SkillScriptError {
    #[error("Skill script request is invalid")]
    InvalidRequest,
    /// sealed 脚本仓（密钥 / 密文 / 清单）错误，稳定码由内部错误决定。只属于团队版。
    #[cfg(not(feature = "me"))]
    #[error("{0}")]
    Sealed(#[from] ScriptVaultError),
    #[error("Requested Skill version is not the version installed on this device")]
    #[cfg_attr(feature = "me", allow(dead_code))]
    VersionMismatch,
    #[cfg_attr(feature = "me", allow(dead_code))]
    #[error("This tool call was already executed; the original result is authoritative")]
    Replayed,
    #[error("Skill was not found")]
    NotFound,
    #[error("Skill is disabled")]
    Disabled,
    #[error("Skill script path is invalid")]
    PathInvalid,
    #[error("Skill script must be inside scripts/")]
    OutsideScripts,
    #[error("Skill content changed; reload it before running the script")]
    HashMismatch,
    /// Skill 目录超过运行快照上限（与安装上限 `SKILL_MAX_*` 同档，Q-87）。
    #[error("Skill is too large to snapshot for script execution")]
    SnapshotTooLarge,
    /// Skill 内有路径超过快照路径长度上限（`MAX_SNAPSHOT_PATH_UNITS` / 单段 255，Q-87）。
    #[error("Skill contains a path too long to snapshot for script execution")]
    SnapshotPathTooLong,
    /// 快照准备阶段超过预算（`prepare::SNAPSHOT_PREPARE_DEADLINE`，Q-94）。后台构建继续，可重试。
    #[error(
        "Preparing the Skill snapshot took too long; it continues in the background, retry shortly"
    )]
    SnapshotPrepareTimeout,
    #[error("Builtin Skill authorization is missing or expired; load the Skill again")]
    BuiltinGrantRequired,
    #[error("Script runtime is unsupported")]
    UnsupportedRuntime,
    /// Windows 上 `.sh` 靠 Git 自带的 bash 跑；其它平台用系统的 bash，没有可装的 Git for Windows。
    #[cfg_attr(
        target_os = "windows",
        error("Git Bash was not found; install Git for Windows")
    )]
    #[cfg_attr(not(target_os = "windows"), error("bash was not found on this system"))]
    BashRuntimeNotFound,
    #[error("Network host is invalid")]
    NetworkHostInvalid,
    #[error("Thread is not bound to a local workspace")]
    WorkspaceUnavailable,
    /// 可写根等于或落在应用数据 / 安装目录里（`SandboxError::WorkspaceProtected`）；包住它们时
    /// Windows 遮挡后照常执行，只有还不会遮挡的平台（macOS）仍按此拒绝。
    #[error(
        "The project folder is (or sits inside) StablEdge's application data or install directory (on macOS, also when it contains them), so scripts cannot run there for safety; bind the project to an ordinary folder outside them"
    )]
    WorkspaceProtected,
    #[error("The OS sandbox is unavailable")]
    SandboxUnavailable,
    #[error(
        "Windows sandbox networking is not enabled; packaged builds use Settings > Agent > Windows Skill sandbox networking, while debug builds must restart with STABLEDGE_WFP_DEV_HELPER=1"
    )]
    SandboxNetworkSetupRequired,
    #[error(
        "The Windows sandbox network helper is outdated; repair it in Settings > Agent > Windows Skill sandbox networking (needs administrator approval)"
    )]
    SandboxNetworkHelperOutdated,
    /// Linux：调用临时目录所在的本机应用目录落在内存文件系统上（`call_temp`）。换个地方才能解决，重试无效。
    #[error(
        "The sandbox temporary directory is on a memory-backed filesystem (tmpfs, ramfs or hugetlbfs), where the files a script writes would use RAM without limit; start the app with XDG_DATA_HOME set to a directory on disk"
    )]
    SandboxTempOnMemoryFs,
    /// 对话的工作区就是 Linux 上调用临时目录的基目录，或在它里面（`call_temp::keep_apart`）。工作区
    /// 包住基目录的不报这个码：照常执行，基目录由执行层遮住。
    #[error(
        "The workspace of this conversation is, or lies inside, the app's own sandbox temporary directory, which holds the temporary files of other script runs; use a project folder outside the app's local data directory"
    )]
    WorkspaceOverlapsSandboxTemp,
    #[error("Skill script timed out")]
    Timeout,
    /// 这次调用的所有进程加起来超了沙箱的整组内存上限，整组已被结束（`SandboxError::MemoryLimitExceeded`）。
    /// 和超时一样不交回已产生的输出；原样重试结果相同，所以不可重试。不分平台：哪个平台的沙箱探到了就报这个。
    #[error("Skill script was stopped because it used more memory than allowed")]
    MemoryLimitExceeded,
    #[error("Skill script failed to start")]
    Execution,
    /// 遮挡结束后没能恢复受保护目录的继承（`SandboxError::AclRestore`）；下次启动会再恢复。
    #[error(
        "The script sandbox could not restore folder permissions after the run; StablEdge retries on next start"
    )]
    SandboxRestoreFailed,
    /// 启动前核验遮挡没通过（`SandboxError::MaskIncomplete`）：应用数据里有显式允许会让脚本读到，
    /// 宁可不跑（fail closed）；重试也一样，所以不可重试。
    #[error(
        "The script sandbox could not confirm StablEdge's application data is hidden from the script, so the script was not started"
    )]
    SandboxMaskIncomplete,
    /// 首次在这个工作区运行，持久授权还在后台铺（`SandboxError::Preparing`）；重试会接上同一个任务。
    #[error(
        "The script sandbox is preparing folder permissions for this project ({processed} items so far); retry the same call shortly"
    )]
    SandboxPreparing { processed: u64 },
    /// 上次铺授权中断了，这次正接着铺（`SandboxError::PrepareResuming`）；脚本没启动，重试会接上同一个任务。
    #[error(
        "The script sandbox's folder permissions for this project are not ready yet: the previous preparation was interrupted and is resuming now ({processed} items checked so far); the script has not started, retry the same call shortly"
    )]
    SandboxPrepareResuming { processed: u64 },
    /// 同一工作区正有联网方式不同的脚本在跑（`SandboxError::NetworkModeConflict`）。
    #[error(
        "Another script in this project is running with a different network mode; retry after it finishes"
    )]
    SandboxNetworkBusy,
}

impl SkillScriptError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidRequest => "SKILL_SCRIPT_REQUEST_INVALID",
            #[cfg(not(feature = "me"))]
            Self::Sealed(inner) => inner.code(),
            Self::VersionMismatch => "SKILL_SCRIPT_VERSION_MISMATCH",
            #[cfg(not(feature = "me"))]
            Self::Replayed => crate::enterprise_skills::replay_ledger::CODE_REPLAYED,
            #[cfg(feature = "me")]
            Self::Replayed => CODE_REPLAYED,
            Self::NotFound => "SKILL_SCRIPT_NOT_FOUND",
            Self::Disabled => "SKILL_SCRIPT_DISABLED",
            Self::PathInvalid => "SKILL_SCRIPT_PATH_INVALID",
            Self::OutsideScripts => "SKILL_SCRIPT_OUTSIDE_SCRIPTS",
            Self::HashMismatch => "SKILL_SCRIPT_HASH_MISMATCH",
            Self::SnapshotTooLarge => "SKILL_SCRIPT_SNAPSHOT_TOO_LARGE",
            Self::SnapshotPathTooLong => "SKILL_SCRIPT_SNAPSHOT_PATH_TOO_LONG",
            Self::SnapshotPrepareTimeout => "SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT",
            Self::BuiltinGrantRequired => "SKILL_SCRIPT_BUILTIN_GRANT_REQUIRED",
            Self::UnsupportedRuntime => "SKILL_SCRIPT_UNSUPPORTED_RUNTIME",
            Self::BashRuntimeNotFound => "SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND",
            Self::NetworkHostInvalid => "SKILL_SCRIPT_NETWORK_HOST_INVALID",
            Self::WorkspaceUnavailable => "SKILL_SCRIPT_WORKSPACE_UNAVAILABLE",
            Self::WorkspaceProtected => "SKILL_SCRIPT_WORKSPACE_PROTECTED",
            Self::SandboxUnavailable => "SKILL_SCRIPT_SANDBOX_UNAVAILABLE",
            Self::SandboxNetworkSetupRequired => "SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED",
            Self::SandboxNetworkHelperOutdated => "SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED",
            Self::SandboxTempOnMemoryFs => "SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS",
            Self::WorkspaceOverlapsSandboxTemp => "SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP",
            Self::Timeout => "SKILL_SCRIPT_TIMEOUT",
            Self::MemoryLimitExceeded => "SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED",
            Self::Execution => "SKILL_SCRIPT_EXECUTION_FAILED",
            Self::SandboxRestoreFailed => "SKILL_SCRIPT_SANDBOX_RESTORE_FAILED",
            Self::SandboxMaskIncomplete => "SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE",
            Self::SandboxPreparing { .. } => "SKILL_SCRIPT_SANDBOX_PREPARING",
            Self::SandboxPrepareResuming { .. } => "SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING",
            Self::SandboxNetworkBusy => "SKILL_SCRIPT_SANDBOX_NETWORK_BUSY",
        }
    }

    /// 脚本可能已经启动过（或无法判断）的失败：恢复继承在脚本结束后才做，失败时脚本多半已跑完；
    /// 超出内存上限的脚本肯定跑过。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn may_have_started(&self) -> bool {
        matches!(
            self,
            Self::Timeout
                | Self::MemoryLimitExceeded
                | Self::Execution
                | Self::SandboxRestoreFailed
        )
    }

    /// sealed 脚本仓的密钥暂不可用（可重试）；Me 没有 sealed 脚本仓。
    pub fn sealed_key_unavailable(&self) -> bool {
        #[cfg(not(feature = "me"))]
        if matches!(self, Self::Sealed(ScriptVaultError::KeyUnavailable(_))) {
            return true;
        }
        false
    }

    pub fn status(&self) -> axum::http::StatusCode {
        use axum::http::StatusCode;
        match self {
            Self::NotFound => StatusCode::NOT_FOUND,
            #[cfg(not(feature = "me"))]
            Self::Sealed(ScriptVaultError::ScriptNotFound) => StatusCode::NOT_FOUND,
            #[cfg(not(feature = "me"))]
            Self::Sealed(ScriptVaultError::KeyUnavailable(_)) => StatusCode::SERVICE_UNAVAILABLE,
            #[cfg(not(feature = "me"))]
            Self::Sealed(ScriptVaultError::Store(_)) => StatusCode::INTERNAL_SERVER_ERROR,
            #[cfg(not(feature = "me"))]
            Self::Sealed(_) => StatusCode::CONFLICT,
            Self::VersionMismatch | Self::Replayed => StatusCode::CONFLICT,
            Self::Disabled | Self::BuiltinGrantRequired => StatusCode::FORBIDDEN,
            Self::HashMismatch => StatusCode::CONFLICT,
            Self::Timeout | Self::SnapshotPrepareTimeout => StatusCode::GATEWAY_TIMEOUT,
            Self::SandboxUnavailable
            | Self::SandboxNetworkSetupRequired
            | Self::SandboxNetworkHelperOutdated
            | Self::SandboxTempOnMemoryFs
            | Self::SandboxPreparing { .. }
            | Self::SandboxPrepareResuming { .. } => StatusCode::SERVICE_UNAVAILABLE,
            Self::SandboxNetworkBusy => StatusCode::CONFLICT,
            Self::Execution | Self::SandboxRestoreFailed | Self::SandboxMaskIncomplete => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
            Self::WorkspaceProtected => StatusCode::UNPROCESSABLE_ENTITY,
            // 请求本身没问题，但在现有限制下处理不了，重试无效（和快照超限同一类）。显式列出，
            // 不靠下面的兜底：兜底哪天改了，这一种不该跟着变。
            Self::MemoryLimitExceeded => StatusCode::UNPROCESSABLE_ENTITY,
            _ => StatusCode::UNPROCESSABLE_ENTITY,
        }
    }
}

/// 沙盒错误对外映射成的 Skill 脚本错误（本地与 sealed 两条路径共用，见 `service::run_in_sandbox`）。
pub(super) fn map_sandbox_error(error: SandboxError) -> SkillScriptError {
    match error {
        SandboxError::Timeout => SkillScriptError::Timeout,
        // 必须显式列：漏了会落进最后的兜底，悄悄变成「启动失败」，编译器不会提醒。
        SandboxError::MemoryLimitExceeded => SkillScriptError::MemoryLimitExceeded,
        SandboxError::NetworkSetupRequired => SkillScriptError::SandboxNetworkSetupRequired,
        SandboxError::NetworkHelperOutdated => SkillScriptError::SandboxNetworkHelperOutdated,
        SandboxError::WorkspaceProtected => SkillScriptError::WorkspaceProtected,
        SandboxError::AclRestore => SkillScriptError::SandboxRestoreFailed,
        SandboxError::MaskIncomplete => SkillScriptError::SandboxMaskIncomplete,
        SandboxError::Preparing { processed } => SkillScriptError::SandboxPreparing { processed },
        SandboxError::PrepareResuming { processed } => {
            SkillScriptError::SandboxPrepareResuming { processed }
        }
        SandboxError::NetworkModeConflict => SkillScriptError::SandboxNetworkBusy,
        SandboxError::Unavailable | SandboxError::WfpSetupFailed { .. } | SandboxError::Setup => {
            SkillScriptError::SandboxUnavailable
        }
        _ => SkillScriptError::Execution,
    }
}

/// 沙盒错误在日志里的稳定短码。
pub(super) fn sandbox_error_code(error: &SandboxError) -> &'static str {
    match error {
        SandboxError::Policy(_) => "POLICY_REJECTED",
        SandboxError::WorkspaceProtected => "WORKSPACE_PROTECTED",
        SandboxError::Timeout => "TIMEOUT",
        SandboxError::MemoryLimitExceeded => "MEMORY_LIMIT_EXCEEDED",
        SandboxError::Unavailable => "UNAVAILABLE",
        SandboxError::NetworkSetupRequired => "NETWORK_SETUP_REQUIRED",
        SandboxError::NetworkHelperOutdated => "NETWORK_HELPER_OUTDATED",
        SandboxError::WfpSetupFailed { .. } => "WFP_SETUP_FAILED",
        SandboxError::Setup => "SETUP_FAILED",
        SandboxError::Spawn => "SPAWN_FAILED",
        SandboxError::Wait => "WAIT_FAILED",
        SandboxError::AclRestore => "ACL_RESTORE_FAILED",
        SandboxError::MaskIncomplete => "MASK_INCOMPLETE",
        SandboxError::Preparing { .. } => "PREPARING",
        SandboxError::PrepareResuming { .. } => "PREPARE_RESUMING",
        SandboxError::NetworkModeConflict => "NETWORK_MODE_CONFLICT",
    }
}

#[cfg(test)]
#[path = "error_tests.rs"]
mod tests;
