//! `core.longpaths` 的单一来源：工作树域的 git 命令行参数与 Agent 终端的环境变量注入共用。
//!
//! 沙箱、子代理工作树放在用户数据目录深处，加上仓库内相对路径很容易超过 Windows 的 MAX_PATH；
//! 其它平台上 git 忽略这个键。

use std::ffi::OsStr;

macro_rules! long_paths_key {
    () => {
        "core.longpaths"
    };
}
macro_rules! long_paths_value {
    () => {
        "true"
    };
}

pub(crate) const LONG_PATHS_KEY: &str = long_paths_key!();
pub(crate) const LONG_PATHS_VALUE: &str = long_paths_value!();
/// `git -c` 的参数形态。
pub(crate) const LONG_PATHS_ARG: &str = concat!(long_paths_key!(), "=", long_paths_value!());

/// git 2.31+ 从环境变量读的额外配置：`GIT_CONFIG_COUNT` 项，第 n 项为 `KEY_n` / `VALUE_n`。
pub(crate) const ENV_GIT_CONFIG_COUNT: &str = "GIT_CONFIG_COUNT";
pub(crate) const ENV_GIT_CONFIG_KEY_PREFIX: &str = "GIT_CONFIG_KEY_";
pub(crate) const ENV_GIT_CONFIG_VALUE_PREFIX: &str = "GIT_CONFIG_VALUE_";

/// 在已有的环境配置后追加一项 `core.longpaths=true`，返回要写入子进程的环境变量。
pub(crate) fn long_paths_env(existing_count: Option<&OsStr>) -> Vec<(String, String)> {
    append_config_env(existing_count, &[long_paths_entry()])
}

/// `core.longpaths=true` 这一项（键，值）。
pub(crate) fn long_paths_entry() -> (String, String) {
    (LONG_PATHS_KEY.to_string(), LONG_PATHS_VALUE.to_string())
}

/// 在已有的环境配置后按顺序追加 `entries`（键，值），返回要写入子进程的环境变量。
/// longpaths 与执行层推送阻断（`issues::push_guard`）共用这一处。
///
/// 已有 `GIT_CONFIG_COUNT` 时序号顺延，不覆盖已有项；它不是合法的非负整数时什么都不加——
/// git 本来就会拒绝这样的环境，改写它反而会悄悄改变用户的配置。
pub(crate) fn append_config_env(
    existing_count: Option<&OsStr>,
    entries: &[(String, String)],
) -> Vec<(String, String)> {
    let start = match existing_count {
        None => 0,
        Some(raw) => match raw
            .to_str()
            .and_then(|text| text.trim().parse::<usize>().ok())
        {
            Some(count) => count,
            None => return Vec::new(),
        },
    };
    if entries.is_empty() {
        return Vec::new();
    }
    let mut env = Vec::with_capacity(entries.len() * 2 + 1);
    for (offset, (key, value)) in entries.iter().enumerate() {
        let index = start + offset;
        env.push((format!("{ENV_GIT_CONFIG_KEY_PREFIX}{index}"), key.clone()));
        env.push((
            format!("{ENV_GIT_CONFIG_VALUE_PREFIX}{index}"),
            value.clone(),
        ));
    }
    env.push((
        ENV_GIT_CONFIG_COUNT.to_string(),
        (start + entries.len()).to_string(),
    ));
    env
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arg_matches_key_and_value() {
        assert_eq!(
            LONG_PATHS_ARG,
            format!("{LONG_PATHS_KEY}={LONG_PATHS_VALUE}")
        );
    }

    #[test]
    fn env_starts_at_zero_without_existing_config() {
        assert_eq!(
            long_paths_env(None),
            vec![
                ("GIT_CONFIG_KEY_0".to_string(), "core.longpaths".to_string()),
                ("GIT_CONFIG_VALUE_0".to_string(), "true".to_string()),
                ("GIT_CONFIG_COUNT".to_string(), "1".to_string()),
            ]
        );
    }

    #[test]
    fn env_appends_after_existing_entries() {
        let env = long_paths_env(Some(OsStr::new("2")));
        assert_eq!(env[0], ("GIT_CONFIG_KEY_2".into(), LONG_PATHS_KEY.into()));
        assert_eq!(
            env[1],
            ("GIT_CONFIG_VALUE_2".into(), LONG_PATHS_VALUE.into())
        );
        assert_eq!(env[2], ("GIT_CONFIG_COUNT".into(), "3".into()));
    }

    #[test]
    fn env_leaves_invalid_count_untouched() {
        assert!(long_paths_env(Some(OsStr::new("abc"))).is_empty());
        assert!(long_paths_env(Some(OsStr::new("-1"))).is_empty());
    }

    #[test]
    fn append_numbers_every_entry_after_existing_count() {
        let entries = vec![
            long_paths_entry(),
            ("a.b".to_string(), "1".to_string()),
            ("a.b".to_string(), "2".to_string()),
        ];
        let env = append_config_env(Some(OsStr::new("2")), &entries);
        assert_eq!(env.len(), entries.len() * 2 + 1);
        assert_eq!(env[0], ("GIT_CONFIG_KEY_2".into(), LONG_PATHS_KEY.into()));
        assert_eq!(env[2], ("GIT_CONFIG_KEY_3".into(), "a.b".into()));
        assert_eq!(env[5], ("GIT_CONFIG_VALUE_4".into(), "2".into()));
        assert_eq!(env[6], ("GIT_CONFIG_COUNT".into(), "5".into()));
    }

    #[test]
    fn append_without_entries_changes_nothing() {
        assert!(append_config_env(None, &[]).is_empty());
        assert!(append_config_env(Some(OsStr::new("3")), &[]).is_empty());
    }
}
