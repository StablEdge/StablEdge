//! 安装审批卡的风险评估（结构文档 §2.1）：只在宿主做，结果是风险码列表。
//!
//! - command 带路径分隔符却不是绝对路径 → `relative_command`；
//! - command 不是绝对路径，也不在 [`MCP_LAUNCHER_ALLOWLIST`] 里 → `launcher_not_allowlisted`；
//! - 环境变量名像凭据，或值引用了 `${secret:…}` → `has_env_secrets`；
//! - SAC 开着且启动器会现取包（[`MCP_FETCHING_LAUNCHERS`]）→ `sac_blocks_new_modules`（[`sac_risk`]）。

use super::super::config::interpolate::secret_refs;
use super::super::config::secret_like::is_credential_name;
use super::constants::{
    LAUNCHER_EXTENSIONS, MCP_FETCHING_LAUNCHERS, MCP_LAUNCHER_ALLOWLIST, PATH_SEPARATORS,
    RISK_HAS_ENV_SECRETS, RISK_LAUNCHER_NOT_ALLOWLISTED, RISK_RELATIVE_COMMAND,
};
use crate::sac::SacState;
use std::collections::BTreeMap;
use std::path::Path;

/// 去掉 Windows 可执行后缀后的小写启动器名。
fn launcher_stem(command: &str) -> String {
    let lower = command.trim().to_ascii_lowercase();
    LAUNCHER_EXTENSIONS
        .iter()
        .find_map(|ext| lower.strip_suffix(ext).map(str::to_owned))
        .unwrap_or(lower)
}

fn is_absolute(command: &str) -> bool {
    Path::new(command.trim()).is_absolute()
}

fn has_separator(command: &str) -> bool {
    command.contains(PATH_SEPARATORS)
}

pub fn is_allowlisted_launcher(command: &str) -> bool {
    !has_separator(command) && MCP_LAUNCHER_ALLOWLIST.contains(&launcher_stem(command).as_str())
}

/// 评估一条 stdio 服务器；顺序固定，便于前端与测试比对。
pub fn assess(command: &str, env: &BTreeMap<String, String>) -> Vec<&'static str> {
    let mut risk = Vec::new();
    let absolute = is_absolute(command);
    if !absolute && has_separator(command) {
        risk.push(RISK_RELATIVE_COMMAND);
    }
    if !absolute && !is_allowlisted_launcher(command) {
        risk.push(RISK_LAUNCHER_NOT_ALLOWLISTED);
    }
    let env_secret = env
        .iter()
        .any(|(name, value)| is_credential_name(name) || !secret_refs(value).is_empty());
    if env_secret {
        risk.push(RISK_HAS_ENV_SECRETS);
    }
    risk
}

/// 启动器会现从包仓库取包、且给定的 SAC 状态会拦新装扩展模块时的风险码。
pub fn sac_risk(command: &str, state: SacState) -> Option<&'static str> {
    let fetches = !has_separator(command)
        && MCP_FETCHING_LAUNCHERS.contains(&launcher_stem(command).as_str());
    if !fetches {
        return None;
    }
    crate::sac::install_risk_for(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    #[test]
    fn allowlisted_launchers_are_clean() {
        for command in [
            "npx", "node", "uvx", "python", "python3", "uv", "NPX.CMD", "node.exe",
        ] {
            assert!(assess(command, &env(&[])).is_empty(), "{command}");
        }
    }

    #[test]
    fn unknown_bare_command_is_flagged() {
        assert_eq!(
            assess("curl", &env(&[])),
            vec![RISK_LAUNCHER_NOT_ALLOWLISTED]
        );
    }

    #[test]
    fn relative_path_is_flagged_twice() {
        assert_eq!(
            assess("./bin/server", &env(&[])),
            vec![RISK_RELATIVE_COMMAND, RISK_LAUNCHER_NOT_ALLOWLISTED]
        );
        assert_eq!(
            assess("tools\\node", &env(&[])),
            vec![RISK_RELATIVE_COMMAND, RISK_LAUNCHER_NOT_ALLOWLISTED]
        );
    }

    #[test]
    fn absolute_path_is_not_flagged() {
        let absolute = if cfg!(windows) {
            "C:\\tools\\server.exe"
        } else {
            "/usr/local/bin/server"
        };
        assert!(assess(absolute, &env(&[])).is_empty());
    }

    #[test]
    fn env_secrets_are_flagged_by_name_or_reference() {
        let by_name = env(&[("GITHUB_TOKEN", "${env:GITHUB_TOKEN}")]);
        assert_eq!(assess("npx", &by_name), vec![RISK_HAS_ENV_SECRETS]);
        let by_ref = env(&[("UPSTREAM", "${secret:shared/upstream}")]);
        assert_eq!(assess("npx", &by_ref), vec![RISK_HAS_ENV_SECRETS]);
        let plain = env(&[("LOG_LEVEL", "debug")]);
        assert!(assess("npx", &plain).is_empty());
    }

    #[test]
    fn fetching_launchers_warn_only_when_sac_is_on() {
        use crate::sac::RISK_SAC_BLOCKS_NEW_MODULES;
        for command in ["npx", "uvx", "NPX.CMD", "uvx.exe"] {
            assert_eq!(
                sac_risk(command, SacState::On),
                Some(RISK_SAC_BLOCKS_NEW_MODULES),
                "{command}"
            );
            for state in [SacState::Off, SacState::Evaluation, SacState::NotApplicable] {
                assert_eq!(sac_risk(command, state), None, "{command}");
            }
        }
        for command in ["node", "python", "./bin/npx", "C:\\tools\\server.exe"] {
            assert_eq!(sac_risk(command, SacState::On), None, "{command}");
        }
    }
}
