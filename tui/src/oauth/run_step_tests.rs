use std::ffi::OsStr;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

use super::*;

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn exec(program: &str) -> Exec {
    Exec {
        program: program.to_owned(),
        args: vec!["auth".to_owned(), "login".to_owned()],
        env_remove: vec!["GITLAB_TOKEN".to_owned()],
        env: vec![("PATH".to_owned(), "/opt/bin".to_owned())],
        cwd: String::new(),
    }
}

fn absolute_program() -> String {
    std::env::temp_dir()
        .join("glab")
        .to_string_lossy()
        .into_owned()
}

#[test]
fn enter_runs_here_when_there_is_an_exec() {
    let step = RunStep::new("glab auth login".into(), Some(exec("/x/glab")), false);
    assert!(matches!(
        step.key(&key(KeyCode::Enter)),
        PanelAction::RunHere
    ));
    assert!(matches!(step.key(&key(KeyCode::Esc)), PanelAction::Close));
    assert!(matches!(
        step.key(&key(KeyCode::Char('x'))),
        PanelAction::Stay
    ));
}

#[test]
fn enter_closes_or_continues_without_an_exec() {
    let login = RunStep::new("glab auth login".into(), None, false);
    assert!(matches!(
        login.key(&key(KeyCode::Enter)),
        PanelAction::Close
    ));
    let setup = RunStep::new("tool init".into(), None, true);
    assert!(matches!(
        setup.key(&key(KeyCode::Enter)),
        PanelAction::ContinueLogin
    ));
}

#[test]
fn a_failed_start_is_not_retried() {
    let mut step = RunStep::new("glab auth login".into(), Some(exec("/x/glab")), true);
    step.note = RunNote::Failed("not found".into());
    assert!(!step.can_run());
    assert!(matches!(
        step.key(&key(KeyCode::Enter)),
        PanelAction::ContinueLogin
    ));
    step.note = RunNote::NotYet;
    assert!(matches!(
        step.key(&key(KeyCode::Enter)),
        PanelAction::RunHere
    ));
}

#[test]
fn runnable_needs_capability_absolute_path_and_file() {
    let abs = absolute_program();
    assert!(runnable(Some(exec(&abs)), true, |_| true).is_some());
    assert!(runnable(Some(exec(&abs)), false, |_| true).is_none());
    assert!(runnable(Some(exec(&abs)), true, |_| false).is_none());
    assert!(runnable(Some(exec("glab")), true, |_| true).is_none());
    assert!(runnable(None, true, |_| true).is_none());
}

#[test]
fn command_follows_the_exec_exactly() {
    let abs = absolute_program();
    let cmd = command(&exec(&abs));
    assert_eq!(cmd.get_program(), OsStr::new(&abs));
    let args: Vec<&OsStr> = cmd.get_args().collect();
    assert_eq!(args, [OsStr::new("auth"), OsStr::new("login")]);
    let envs: Vec<(String, Option<String>)> = cmd
        .get_envs()
        .map(|(k, v)| {
            (
                k.to_string_lossy().to_uppercase(),
                v.map(|v| v.to_string_lossy().into_owned()),
            )
        })
        .collect();
    assert!(envs.contains(&("GITLAB_TOKEN".to_owned(), None)));
    assert!(envs.contains(&("PATH".to_owned(), Some("/opt/bin".to_owned()))));
    assert_eq!(envs.len(), 2);
    assert_eq!(cmd.get_current_dir(), Some(std::env::temp_dir().as_path()));
}

#[test]
fn command_uses_the_given_cwd() {
    let mut e = exec(&absolute_program());
    e.cwd = std::env::temp_dir()
        .join("work")
        .to_string_lossy()
        .into_owned();
    let cmd = command(&e);
    assert_eq!(
        cmd.get_current_dir(),
        Some(std::env::temp_dir().join("work").as_path())
    );
}
