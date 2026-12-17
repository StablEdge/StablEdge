//! cli_install 里各平台不一样的那部分，只在这里写成数据：这台机器上能用哪些来源、pip 装到哪里、
//! 应用自有 Python 环境里解释器的相对位置。
//!
//! 计划、模板、准备步骤、安装后定位只读这些数据（经 [`InstallEnv`](super::resolve::InstallEnv) 注入），
//! 自己不按平台分支；测试注入别的取值，在任何系统上都能把每条路径跑到。

use super::constants::SOURCE_SYSTEM;
use super::system_pkg;
use std::sync::OnceLock;

/// 这个平台声明支持的安装来源（来源名）；还没有在其上验证过的平台，清单为空。
/// 这台机器上真正能用的是 [`available_sources`]：声明了的来源里，系统包管理器还要看机器上有没有。
#[cfg(windows)]
pub const CLI_INSTALL_SOURCES: &[&str] = {
    use super::constants::{SOURCE_NPM, SOURCE_PIP, SOURCE_WINGET};
    &[SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP]
};
#[cfg(target_os = "linux")]
pub const CLI_INSTALL_SOURCES: &[&str] = {
    use super::constants::{SOURCE_NPM, SOURCE_PIP};
    &[SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM]
};
#[cfg(not(any(windows, target_os = "linux")))]
pub const CLI_INSTALL_SOURCES: &[&str] = &[];

/// 声明清单里这台机器上真正能用的来源。只有系统包管理器来源要看机器：找不到提权程序或安装器
/// （`system_ready` 为假）就去掉它；其余来源原样保留、顺序不变。
pub fn filter_available(declared: &[&'static str], system_ready: bool) -> Vec<&'static str> {
    declared
        .iter()
        .copied()
        .filter(|source| *source != SOURCE_SYSTEM || system_ready)
        .collect()
}

/// 这台机器上能用的安装来源（来源名），进程内只算一次。不在其中的来源，预览一律拒绝；宿主启动
/// sidecar 时把这份清单经 [`ENV_CLI_INSTALL_SOURCES`] 告诉它，`cli_install` 工具的说明和来源枚举
/// 按清单生成，清单为空时不提供该工具。平台没声明系统包管理器来源时不去探测机器。
pub fn available_sources() -> &'static [&'static str] {
    static AVAILABLE: OnceLock<Vec<&'static str>> = OnceLock::new();
    AVAILABLE.get_or_init(|| {
        let system_ready =
            CLI_INSTALL_SOURCES.contains(&SOURCE_SYSTEM) && system_pkg::detect().is_some();
        filter_available(CLI_INSTALL_SOURCES, system_ready)
    })
}

/// 传给 sidecar 的环境变量：值是 [`available_sources`] 用 [`CLI_INSTALL_SOURCES_SEPARATOR`] 连起来。
/// sidecar 侧同名常量在 `python/app/cli/install_constants.py`。
pub const ENV_CLI_INSTALL_SOURCES: &str = "STABLEDGE_CLI_INSTALL_SOURCES";
pub const CLI_INSTALL_SOURCES_SEPARATOR: &str = ",";

/// [`ENV_CLI_INSTALL_SOURCES`] 的值。
pub fn sources_env_value() -> String {
    available_sources().join(CLI_INSTALL_SOURCES_SEPARATOR)
}

/// pip 把包装到哪里。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipTarget {
    /// 用户自己的 Python（PATH 里第一个，跳过应用自带的）的用户级目录：`pip install --user`。
    UserSite,
    /// 应用自有环境 `<user_root>/runtime/py-cli`：用应用自带的 Python 建的独立环境，pip 装进去。
    /// 不动用户的 Python（有的系统不让往系统 Python 的用户级目录装包，也可能根本没装 pip）。
    AppEnv,
}

/// pip 落点的默认值，只在这里定义一次。
#[cfg(windows)]
pub const CLI_INSTALL_PIP_TARGET: PipTarget = PipTarget::UserSite;
#[cfg(not(windows))]
pub const CLI_INSTALL_PIP_TARGET: PipTarget = PipTarget::AppEnv;

/// `{user_root}/runtime` 下的二级段名：pip 的应用自有环境。
pub const DIR_PY_CLI: &str = "py-cli";
/// 建（或修复）应用自有环境：`<应用自带的 python> -m venv <目录>`。每次安装前都执行一遍：环境不存在就建；
/// 已存在时只重写环境配置和解释器入口、补上 pip，不动里面装好的包（应用升级换了自带 Python 后靠它修复）。
pub const PY_ENV_CREATE_ARGS: &[&str] = &["-m", "venv"];
/// 应用自有环境里解释器的相对位置（venv 的固定布局）；它所在的目录也是 pip 放命令入口的目录。
/// 程序名去后缀后是 [`PYTHON_PROGRAM`](super::constants::PYTHON_PROGRAM)，白名单不用另加。
#[cfg(windows)]
pub const PY_ENV_PYTHON_SEGMENTS: &[&str] = &["Scripts", "python.exe"];
#[cfg(not(windows))]
pub const PY_ENV_PYTHON_SEGMENTS: &[&str] = &["bin", "python"];

#[cfg(test)]
mod tests {
    use super::super::constants::{CLI_INSTALLER_ALLOWLIST, SOURCE_NPM, SOURCE_PIP, SOURCE_WINGET};
    use super::*;

    /// 平台清单只能从安装器白名单里有的来源里取，不重复；传给 sidecar 的值能按分隔符原样拆回来。
    #[test]
    fn platform_sources_are_known_and_round_trip() {
        for (index, source) in CLI_INSTALL_SOURCES.iter().enumerate() {
            let known = CLI_INSTALLER_ALLOWLIST
                .iter()
                .any(|(name, _)| name == source);
            assert!(known, "{source}");
            assert!(!CLI_INSTALL_SOURCES[..index].contains(source), "{source}");
        }
        for system_ready in [false, true] {
            let available = filter_available(CLI_INSTALL_SOURCES, system_ready);
            let value = available.join(CLI_INSTALL_SOURCES_SEPARATOR);
            let back: Vec<&str> = value
                .split(CLI_INSTALL_SOURCES_SEPARATOR)
                .filter(|part| !part.is_empty())
                .collect();
            assert_eq!(back, available);
        }
        // 实际清单是声明清单的子集，顺序不变。
        let mut declared = CLI_INSTALL_SOURCES.iter();
        for source in available_sources() {
            assert!(declared.any(|known| known == source), "{source}");
        }
    }

    /// 只有系统包管理器来源看机器；没声明它的清单（Windows 的三来源）怎么都原样不变。
    #[test]
    fn only_the_system_source_depends_on_the_machine() {
        let declared = [SOURCE_NPM, SOURCE_SYSTEM, SOURCE_PIP];
        assert_eq!(filter_available(&declared, true), declared);
        assert_eq!(filter_available(&declared, false), [SOURCE_NPM, SOURCE_PIP]);
        let plain = [SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP];
        for system_ready in [false, true] {
            assert_eq!(filter_available(&plain, system_ready), plain);
        }
    }
}
