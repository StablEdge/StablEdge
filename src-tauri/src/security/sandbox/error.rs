//! 沙箱执行层的错误。`Display` 文本就是码，对外怎么映射见 docs/error-codes.md 的沙箱一节。

#[derive(Debug, thiserror::Error)]
pub enum SandboxError {
    #[error("{0}")]
    Policy(&'static str),
    /// 可写根等于或落在受保护目录里（应用数据 / 安装目录），见 [`ProtectedRoots`]；包住受保护目录
    /// 时由后端遮挡，只有还不会遮挡的平台后端才仍按此拒绝。
    ///
    /// [`ProtectedRoots`]: super::ProtectedRoots
    #[error("SANDBOX_WORKSPACE_PROTECTED")]
    WorkspaceProtected,
    #[error("SANDBOX_UNAVAILABLE")]
    Unavailable,
    // 下面带 `allow(dead_code)` 的变体只有 Windows 后端（联网 Helper、遮挡、持久授权）会构造。不按
    // 平台去掉：跨平台的错误映射（`skill_script/error.rs`）要认得它们，去掉就得给那边的每个分支都加
    // 平台条件。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_NETWORK_SETUP_REQUIRED")]
    NetworkSetupRequired,
    /// 联网助手服务在跑但协议版本过旧（新宿主 + 老助手），需要到设置里修复。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_NETWORK_HELPER_OUTDATED")]
    NetworkHelperOutdated,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_WFP_SETUP_FAILED at {stage}: {os_code}")]
    WfpSetupFailed { stage: String, os_code: u32 },
    #[error("SANDBOX_SETUP_FAILED")]
    Setup,
    #[error("SANDBOX_SPAWN_FAILED")]
    Spawn,
    #[error("SANDBOX_WAIT_FAILED")]
    Wait,
    #[error("SANDBOX_TIMEOUT")]
    Timeout,
    /// 一次调用的所有进程加起来超了整组内存上限，整组已被结束；不交输出（和超时一样）。现在只有 Linux
    /// 后端会构造（`linux_cgroup_run.rs`），别的平台没有整组上限。
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    #[error("SANDBOX_MEMORY_LIMIT_EXCEEDED")]
    MemoryLimitExceeded,
    /// 遮挡结束后没能把受保护目录的继承恢复原样；残留标记已留，下次启动再恢复。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_ACL_RESTORE_FAILED")]
    AclRestore,
    /// 启动前核验遮挡没通过（受保护目录或其子项上仍有本次 SID 的越权允许），脚本没启动。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_MASK_INCOMPLETE")]
    MaskIncomplete,
    /// 工作区的持久授权还在后台铺（首次运行），`processed` 是已处理的对象数。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_PREPARING")]
    Preparing { processed: u64 },
    /// 上次铺到一半中断了（取消、进程被杀、断电），这次运行正接着铺；`processed` 同上。单独成码，
    /// 免得用户和模型以为卡住了或重新从零开始。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_PREPARE_RESUMING")]
    PrepareResuming { processed: u64 },
    /// 同一工作区正有联网方式不同的运行（一个联网、一个断网），稍后重试。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_NETWORK_MODE_CONFLICT")]
    NetworkModeConflict,
}
