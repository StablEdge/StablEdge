use std::ffi::OsStr;
use std::path::PathBuf;

use super::*;

fn runtime(source: Source) -> Runtime {
    Runtime {
        path: PathBuf::from("C:/t/stabledge-tui.exe"),
        version: "0.4.7".to_owned(),
        source,
        updated_at: "2026-12-17T01:00:00Z".to_owned(),
    }
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|arg| (*arg).to_owned()).collect()
}

fn install_source(command: &Command) -> Option<Option<&OsStr>> {
    command
        .get_envs()
        .find(|(key, _)| *key == OsStr::new(INSTALL_SOURCE_ENV))
        .map(|(_, value)| value)
}

#[test]
fn arguments_go_through_unchanged() {
    let given = args(&["--thread", "t 1", "--no-mouse"]);
    let command = command_for(&runtime(Source::Zip), &given);
    assert_eq!(command.get_program(), OsStr::new("C:/t/stabledge-tui.exe"));
    let passed: Vec<&OsStr> = command.get_args().collect();
    assert_eq!(passed, ["--thread", "t 1", "--no-mouse"].map(OsStr::new));
}

#[test]
fn the_install_source_follows_the_runtime() {
    let npm = command_for(&runtime(Source::Npm), &[]);
    assert_eq!(install_source(&npm), Some(Some(OsStr::new(NPM_SOURCE))));
    let zip = command_for(&runtime(Source::Zip), &[]);
    assert_eq!(install_source(&zip), Some(None), "zip 的要去掉这个变量");
}

#[test]
fn only_the_terminal_usages_are_forwarded() {
    assert!(wanted(&[]));
    assert!(wanted(&args(&["--stop-host"])));
    assert!(!wanted(&args(&["exec", "hi"])));
    assert!(!wanted(&args(&["--version"])));
}
