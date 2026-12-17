//! Agent 终端的 git 环境：子代理在沙箱里自己跑的 git 不经工作树域的执行层，靠环境变量开启
//! `core.longpaths`。常驻终端（`bootstrap`）与一次性命令（`shell_execute` oneshot）共用这里。
//! 用户自己的终端保持用户原本的 git 配置，不注入。

use std::ffi::OsStr;

use super::types::TerminalOwner;
use crate::git_worktree::long_paths::{
    append_config_env, long_paths_entry, long_paths_env, ENV_GIT_CONFIG_COUNT,
};

/// 按终端归属与进程里已有的 `GIT_CONFIG_COUNT` 计算要追加的环境变量。
pub(crate) fn agent_git_env(
    owner: TerminalOwner,
    existing_count: Option<&OsStr>,
) -> Vec<(String, String)> {
    if owner != TerminalOwner::Agent {
        return Vec::new();
    }
    long_paths_env(existing_count)
}

/// 同 [`agent_git_env`]，在 longpaths 之后再顺延追加 `extra` 配置项（如执行层推送阻断的
/// `url.*.pushInsteadOf`），整批只写一次 `GIT_CONFIG_COUNT`。
pub(crate) fn agent_git_env_with(
    owner: TerminalOwner,
    existing_count: Option<&OsStr>,
    extra: &[(String, String)],
) -> Vec<(String, String)> {
    if owner != TerminalOwner::Agent {
        return Vec::new();
    }
    let mut entries = Vec::with_capacity(extra.len() + 1);
    entries.push(long_paths_entry());
    entries.extend_from_slice(extra);
    append_config_env(existing_count, &entries)
}

/// 同 [`agent_git_env`]，已有配置取自当前进程环境（子进程会继承它）。
pub fn agent_git_env_from_process(owner: TerminalOwner) -> Vec<(String, String)> {
    let existing = std::env::var_os(ENV_GIT_CONFIG_COUNT);
    agent_git_env(owner, existing.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_worktree::long_paths::{LONG_PATHS_KEY, LONG_PATHS_VALUE};

    #[test]
    fn agent_terminal_gets_long_paths_without_existing_config() {
        let env = agent_git_env(TerminalOwner::Agent, None);
        assert_eq!(
            env,
            vec![
                ("GIT_CONFIG_KEY_0".to_string(), LONG_PATHS_KEY.to_string()),
                (
                    "GIT_CONFIG_VALUE_0".to_string(),
                    LONG_PATHS_VALUE.to_string()
                ),
                ("GIT_CONFIG_COUNT".to_string(), "1".to_string()),
            ]
        );
    }

    #[test]
    fn agent_terminal_appends_after_existing_config() {
        let env = agent_git_env(TerminalOwner::Agent, Some(OsStr::new("3")));
        assert!(env.contains(&("GIT_CONFIG_KEY_3".into(), LONG_PATHS_KEY.into())));
        assert!(env.contains(&("GIT_CONFIG_VALUE_3".into(), LONG_PATHS_VALUE.into())));
        assert!(env.contains(&("GIT_CONFIG_COUNT".into(), "4".into())));
        assert!(!env.iter().any(|(key, _)| key.ends_with("_0")));
    }

    #[test]
    fn extra_entries_follow_long_paths_in_one_count() {
        let extra = vec![("x.y".to_string(), "v".to_string())];
        let env = agent_git_env_with(TerminalOwner::Agent, Some(OsStr::new("1")), &extra);
        assert!(env.contains(&("GIT_CONFIG_KEY_1".into(), LONG_PATHS_KEY.into())));
        assert!(env.contains(&("GIT_CONFIG_KEY_2".into(), "x.y".into())));
        assert!(env.contains(&("GIT_CONFIG_VALUE_2".into(), "v".into())));
        let counts: Vec<_> = env
            .iter()
            .filter(|(k, _)| k == "GIT_CONFIG_COUNT")
            .collect();
        assert_eq!(
            counts,
            vec![&("GIT_CONFIG_COUNT".to_string(), "3".to_string())]
        );
        assert!(agent_git_env_with(TerminalOwner::User, None, &extra).is_empty());
    }

    #[test]
    fn user_terminal_is_not_injected() {
        assert!(agent_git_env(TerminalOwner::User, None).is_empty());
        assert!(agent_git_env(TerminalOwner::User, Some(OsStr::new("1"))).is_empty());
    }
}
