//! 沙箱状态报告的类型：命令 `sandbox_status_query` 的返回体。
//!
//! 类型在所有平台都编：前端的类型定义从这里生成，三个平台生成的结果必须一样。真正去查的只有
//! Linux（`linux_status.rs`）；别的平台返回 [`SandboxStatus::not_applicable`]，不探测也不下结论。
//!
//! 报告只用于展示和诊断，不是开关：需要沙箱的功能能不能跑只由执行路径决定，这里说「可用」而
//! 执行时探测没过，照样拒绝执行。

use serde::Serialize;

/// 非 Linux 平台的 `reason`：这份报告说的是 Linux 的沙箱启动器，在这个平台上没有可报的。
#[cfg(any(test, not(target_os = "linux")))]
pub(super) const REASON_NOT_APPLICABLE: &str = "NOT_APPLICABLE";

// 每个平台只构造其中一部分变体（Linux 不产出 `NotApplicable`，别的平台只产出它），但前端类型
// 要一份完整的枚举，未构造的变体在各自平台上属于预期内。
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SandboxSystemSupport {
    /// 非 Linux：不查，报告里别的字段都不带信息。
    NotApplicable,
    /// 在已验证名单里（`linux_os_release.rs`）。
    Verified,
    /// 不在名单里，或者认不出是什么系统。探测过了照样用沙箱，界面标「此系统未经验证」。
    Unverified,
}

/// 我们给启动器装的那份 AppArmor 配置，在这台机器上看到的事实。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppArmorProfileFacts {
    pub installed: bool,
    pub disabled: bool,
    /// 和包里那份逐字节相同。任何一份读不到、或者太大时是 `None`（比不了）。
    pub matches_packaged: Option<bool>,
    /// 升级时保留了现有的那份，包里的新版另存在旁边。
    pub packaged_copy_saved: bool,
    /// 包里那份在不在。不在说明应用没装全，没有东西可装。
    pub packaged_available: bool,
}

/// 建议用户做哪一步。只给种类：要执行的命令和文案在界面那一侧。
// 只有 Linux 会构造；别的平台上前端类型仍要这份完整的枚举。
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AppArmorProfileAdvice {
    /// 配置不在，包里那份在：重跑安装后脚本把它装上。
    Install,
    /// 配置不在，包里那份也不在：重装应用的安装包。
    ReinstallPackage,
    /// 被停用：去掉停用链接再加载。
    Enable,
    /// 在用的和包里的不一样：换回包里的那份再加载。
    RestorePackaged,
    /// 文件没问题或者比不了：加载一次。
    Reload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppArmorProfileReport {
    pub facts: AppArmorProfileFacts,
    pub advice: AppArmorProfileAdvice,
}

/// 整组资源上限（一次调用或一个长驻 Worker 的所有进程加起来的上限）在这台机器上有没有强制。
///
/// 它是加在沙箱外面的一层，不是隔离：给不出时沙箱照常用，只剩按单个进程算的上限，所以和 `usable` 无关。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupLimitsReport {
    /// 整组的内存上限现在有没有强制。
    pub memory_enforced: bool,
    /// 清单或策略里的 CPU 百分比现在有没有强制。
    pub cpu_enforced: bool,
    /// 整组上限整个给不出时的原因码（`CGROUP_*`，见 `docs/error-codes.md` 的 55.4 节）；给得出时为 `None`。
    /// 给得出而 `cpu_enforced` 为 `false`，是系统没把 cpu 控制器交给用户。
    pub reason: Option<String>,
}

/// 只含本机系统能力的读数（原因码、系统是否验证过、配置文件在不在），不含账号数据和路径。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxStatus {
    /// 启动器的自检过没过。和 `reason` 是否为空始终一致；非 Linux 恒为 `false`，先看 `system`。
    pub usable: bool,
    /// 不可用的原因码：启动器 `probe` 报的 `SBX_*`，或者宿主这一侧的码，整表见
    /// `docs/error-codes.md` 的 55.3 节。写法不合规的记成 `UNRECOGNIZED`。可用时为 `None`。
    pub reason: Option<String>,
    pub system: SandboxSystemSupport,
    /// 只在原因是 AppArmor 不放行时有。
    pub apparmor: Option<AppArmorProfileReport>,
    /// 只有 Linux 有；别的平台恒为 `None`（那里的资源上限不走这套机制，这份报告不说）。
    pub group_limits: Option<GroupLimitsReport>,
}

impl SandboxStatus {
    /// 非 Linux 平台的固定回答。
    #[cfg(any(test, not(target_os = "linux")))]
    pub(super) fn not_applicable() -> Self {
        Self {
            usable: false,
            reason: Some(REASON_NOT_APPLICABLE.to_owned()),
            system: SandboxSystemSupport::NotApplicable,
            apparmor: None,
            group_limits: None,
        }
    }
}

#[cfg(test)]
#[path = "status_tests.rs"]
mod tests;
