//! `terminal_env` 与 `apply_env(.., false)` 对拍（C10）：终端前台跑和图形版可见终端用同一套环境规则。

use super::*;
use std::ffi::OsStr;

const PATH_VALUE: &str = "/opt/stabledge/bin";

/// 命令上设过的环境：`None` 是去掉，`Some` 是设成这个值。
fn envs_of(cmd: &tokio::process::Command) -> BTreeMap<String, Option<String>> {
    cmd.as_std()
        .get_envs()
        .map(|(name, value)| {
            let text = |value: &OsStr| value.to_string_lossy().into_owned();
            (text(name), value.map(text))
        })
        .collect()
}

/// `terminal_env` 换算成同一张表（PATH 后设，覆盖同名的去掉）。
fn expected(env: &TerminalEnv) -> BTreeMap<String, Option<String>> {
    let mut table: BTreeMap<String, Option<String>> =
        env.remove.iter().map(|name| (name.clone(), None)).collect();
    for (name, value) in &env.set {
        table.insert(name.clone(), Some(value.clone()));
    }
    table
}

#[test]
fn terminal_env_matches_apply_env_without_run_env_for_every_entry() {
    for entry in super::super::cli_entries() {
        for path_env in [Some(PATH_VALUE), None] {
            let env = terminal_env(entry, path_env);
            let mut cmd = tokio::process::Command::new(&entry.bin);
            apply_env(&mut cmd, entry, path_env, false);
            assert_eq!(envs_of(&cmd), expected(&env), "{}", entry.id);
            assert_eq!(
                cmd.as_std().get_current_dir(),
                Some(env.cwd.as_path()),
                "{}",
                entry.id
            );
            assert_eq!(env.remove, entry.clear_env, "{}", entry.id);
        }
    }
}

#[test]
fn terminal_env_only_sets_the_search_path() {
    let entry = super::super::cli_entries()
        .next()
        .expect("catalog has a CLI");
    let env = terminal_env(entry, Some(PATH_VALUE));
    assert_eq!(env.set.len(), 1);
    assert_eq!(env.set.get(ENV_PATH).map(String::as_str), Some(PATH_VALUE));
    assert_eq!(env.cwd, std::env::temp_dir());
    assert!(terminal_env(entry, None).set.is_empty());
    for name in entry.run_env.keys() {
        assert!(
            !env.set.contains_key(name),
            "run_env 不进终端前台跑: {name}"
        );
    }
}
