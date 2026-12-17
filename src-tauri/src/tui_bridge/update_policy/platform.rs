//! 策略接口的平台参数（`target` / `arch` / `os_version`）：与 `src/api/updateTarget.ts` 同一个算法。

/// 以下与 `updatePolicyConstants.ts` 同名常量一致（单测核对源码）。
pub(super) const TARGET_WINDOWS_10: &str = "windows-10";
pub(super) const TARGET_WINDOWS_11: &str = "windows-11";
pub(super) const TARGET_MACOS: &str = "macos";
pub(super) const TARGET_LINUX: &str = "linux";
pub(super) const OS_VERSION_WINDOWS_10: &str = "10";
pub(super) const OS_VERSION_WINDOWS_11: &str = "11";
pub(super) const ARCH_X86_64: &str = "x86_64";
pub(super) const ARCH_AARCH64: &str = "aarch64";
pub(super) const WINDOWS_11_MIN_BUILD: u64 = 22000;
/// `10.0.22631.4317` 里 build 在第几段（从 0 数）。
const OS_VERSION_BUILD_INDEX: usize = 2;
/// 策略接口的查询参数名。
const CURRENT_VERSION_PARAM: &str = "current_version";
pub(super) const TARGET_PARAM: &str = "target";
const ARCH_PARAM: &str = "arch";
const OS_VERSION_PARAM: &str = "os_version";
/// `/artifact` 的平台参数名和取值（只认这三个，不收 `windows-11` 这类别名）。
const PLATFORM_PARAM: &str = "platform";
const PLATFORM_WINDOWS: &str = "windows";

/// 策略接口的查询参数（按发出去的顺序）。
pub(super) type Query = Vec<(&'static str, String)>;

/// 策略接口的参数。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Target {
    pub(super) target: &'static str,
    pub(super) arch: &'static str,
    pub(super) os_version: Option<&'static str>,
}

/// `10.0.22631.4317` → 22631；取不到为 `None`（按 Windows 11 处理，与图形版一致）。
pub(super) fn windows_build(os_version: &str) -> Option<u64> {
    os_version
        .trim()
        .split('.')
        .nth(OS_VERSION_BUILD_INDEX)
        .and_then(|segment| segment.parse::<u64>().ok())
        .filter(|build| *build > 0)
}

/// 本机的平台参数。
pub(super) fn local_target() -> Target {
    let os = crate::diag::env::os_info();
    resolve_target(
        std::env::consts::OS,
        std::env::consts::ARCH,
        windows_build(&os.version),
    )
}

/// 本机的查询参数（不含各平台另加的参数）。
pub(super) fn query(current_version: &str) -> Query {
    query_for(current_version, &local_target())
}

/// `/artifact` 的平台参数：`platform` 是 `windows` / `macos` / `linux`，`os_version` 只有 Windows 带。
pub(super) fn artifact_query(target: &Target) -> Query {
    let platform = match target.target {
        TARGET_WINDOWS_10 | TARGET_WINDOWS_11 => PLATFORM_WINDOWS,
        other => other,
    };
    let mut query = vec![
        (PLATFORM_PARAM, platform.to_owned()),
        (ARCH_PARAM, target.arch.to_owned()),
    ];
    if let Some(os_version) = target.os_version {
        query.push((OS_VERSION_PARAM, os_version.to_owned()));
    }
    query
}

/// 平台参数 → 查询参数；`os_version` 只有 Windows 带。
pub(super) fn query_for(current_version: &str, target: &Target) -> Query {
    let mut query = vec![
        (CURRENT_VERSION_PARAM, current_version.to_owned()),
        (TARGET_PARAM, target.target.to_owned()),
        (ARCH_PARAM, target.arch.to_owned()),
    ];
    if let Some(os_version) = target.os_version {
        query.push((OS_VERSION_PARAM, os_version.to_owned()));
    }
    query
}

/// 与 `updateTarget.ts::resolveUpdateTarget` 同一个算法。
pub(super) fn resolve_target(os: &str, arch: &str, build: Option<u64>) -> Target {
    let arch = if arch.contains(ARCH_AARCH64) {
        ARCH_AARCH64
    } else {
        ARCH_X86_64
    };
    match os {
        "windows" if build.is_some_and(|b| b < WINDOWS_11_MIN_BUILD) => Target {
            target: TARGET_WINDOWS_10,
            arch,
            os_version: Some(OS_VERSION_WINDOWS_10),
        },
        "windows" => Target {
            target: TARGET_WINDOWS_11,
            arch,
            os_version: Some(OS_VERSION_WINDOWS_11),
        },
        "macos" => Target {
            target: TARGET_MACOS,
            arch,
            os_version: None,
        },
        _ => Target {
            target: TARGET_LINUX,
            arch,
            os_version: None,
        },
    }
}
