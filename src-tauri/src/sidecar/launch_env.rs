//! 启动 sidecar 时经环境变量告诉它的本机事实。
//!
//! sidecar 不自己判断平台、不探测本机：凡是「这台机器上在哪、开不开」的结论，都由宿主在这里一次
//! 给齐，[`super::command`] 拼启动命令时整批设上。以后多一项只改这里，不动启动流程。
//!
//! 变量名和取值要和 sidecar 一侧的读法对上：
//! - `STABLEDGE_LOG_DIR`：日志目录（`python/app/logging_config.py`）。
//! - [`availability::ENV_PLUGINS_OPEN`]：本平台开不开放插件
//!   （`python/app/plugins/availability.py`）。
//! - [`ENV_CLI_INSTALL_SOURCES`]：这台机器上 `cli_install` 能用哪些来源；sidecar 按清单生成工具说明，
//!   清单为空时不提供该工具（`python/app/cli/install_constants.py`）。
//! - [`ENV_SKILL_SCRIPT_NO_LISTEN`]：沙箱后端有没有声明「Skill 脚本不能监听」
//!   （`security/sandbox/script_limits.rs`）。`1` 是声明了，sidecar 在 `run_script` 的参数说明后面多写
//!   一句；`0` 是没声明（不表示「能监听」），给模型的文字不变。每个平台每次启动都设，sidecar 只认 `1`
//!   （`python/app/tools/skill_script_listen.py`）。
//!
//! 按宿主进程自己的环境变量有条件透传的排查开关（模型请求落盘、E2E 假模型、importtime）不在这里，
//! 仍在 `command.rs`：它们不是本机事实，默认不设。

use std::ffi::OsString;

use crate::cli::install::platform::{sources_env_value, ENV_CLI_INSTALL_SOURCES};
use crate::plugin::availability;
use crate::security::sandbox::scripts_cannot_listen;

const ENV_LOG_DIR: &str = "STABLEDGE_LOG_DIR";
// 下面三个的名字和取值，`python/app/tools/test_skill_script_listen.py` 会读这个文件来核；改了写法
// （不再是一行一个 `const 名字: &str = "值";`）那条测试会失败。
const ENV_SKILL_SCRIPT_NO_LISTEN: &str = "STABLEDGE_SKILL_SCRIPT_NO_LISTEN";
const SCRIPT_NO_LISTEN_DECLARED: &str = "1";
const SCRIPT_NO_LISTEN_NOT_DECLARED: &str = "0";

/// [`ENV_SKILL_SCRIPT_NO_LISTEN`] 的取值。
fn no_listen_value(declared: bool) -> &'static str {
    if declared {
        SCRIPT_NO_LISTEN_DECLARED
    } else {
        SCRIPT_NO_LISTEN_NOT_DECLARED
    }
}

/// 每次启动 sidecar 都要设的环境变量：名字和取值。
pub(super) fn host_facts() -> Vec<(&'static str, OsString)> {
    vec![
        (
            ENV_LOG_DIR,
            crate::observability::logs_dir().into_os_string(),
        ),
        (
            availability::ENV_PLUGINS_OPEN,
            availability::env_value(availability::open()).into(),
        ),
        (ENV_CLI_INSTALL_SOURCES, sources_env_value().into()),
        (
            ENV_SKILL_SCRIPT_NO_LISTEN,
            no_listen_value(scripts_cannot_listen()).into(),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value_of(name: &str) -> Option<OsString> {
        host_facts()
            .into_iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value)
    }

    #[test]
    fn log_dir_keeps_its_published_name() {
        assert_eq!(ENV_LOG_DIR, "STABLEDGE_LOG_DIR");
        let expected = crate::observability::logs_dir().into_os_string();
        assert_eq!(value_of(ENV_LOG_DIR), Some(expected));
    }

    #[test]
    fn plugin_availability_follows_the_host_gate() {
        let expected = availability::env_value(availability::open());
        assert_eq!(
            value_of(availability::ENV_PLUGINS_OPEN),
            Some(expected.into())
        );
    }

    #[test]
    fn cli_install_sources_are_the_available_ones() {
        assert_eq!(
            value_of(ENV_CLI_INSTALL_SOURCES),
            Some(sources_env_value().into())
        );
    }

    #[test]
    fn script_listen_limit_keeps_its_published_name_and_two_values() {
        assert_eq!(
            ENV_SKILL_SCRIPT_NO_LISTEN,
            "STABLEDGE_SKILL_SCRIPT_NO_LISTEN"
        );
        assert_eq!(no_listen_value(true), "1");
        assert_eq!(no_listen_value(false), "0");
    }

    #[test]
    fn script_listen_limit_follows_the_sandbox_backend() {
        let expected = no_listen_value(scripts_cannot_listen());
        assert_eq!(value_of(ENV_SKILL_SCRIPT_NO_LISTEN), Some(expected.into()));
    }

    #[test]
    fn no_name_is_given_twice() {
        let mut names: Vec<&str> = host_facts().into_iter().map(|(name, _)| name).collect();
        let total = names.len();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), total);
    }
}
