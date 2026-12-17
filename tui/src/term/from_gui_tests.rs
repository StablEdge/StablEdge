use super::*;

use crate::term::wt_handoff::{wt_args, WtTab};

const THREAD: &str = "thread-0123abcd";
const EXE: &str = r"C:\Program Files\StablEdge\stabledge-tui.exe";
const HOME: &str = r"C:\Users\u";
const PROFILE: &str = "StablEdge";

fn strings(args: &[OsString]) -> Vec<String> {
    args.iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

/// 图形版给的参数 → 交给 wt 的完整参数（与 `launch` 同一套组装）。
fn wt_for(gui_args: &[&str], new_window: bool, profile: Option<&str>) -> Vec<String> {
    let tab = WtTab {
        window: Some(window(new_window)),
        profile,
        title: PROFILE,
        cwd: Path::new(HOME),
        exe: Path::new(EXE),
    };
    strings(&wt_args(&tab, &relaunch_args(gui_args)))
}

#[test]
fn relaunch_drops_gui_flags_and_adds_no_spawn() {
    let args = relaunch_args(&["--from-gui", "--new-window"]);
    assert_eq!(strings(&args), ["--no-spawn"]);
    let args = relaunch_args(&["--from-gui", "--thread", THREAD]);
    assert_eq!(strings(&args), ["--thread", THREAD, "--no-spawn"]);
}

#[test]
fn relaunch_keeps_existing_no_spawn_once_and_drops_handoff() {
    let args = relaunch_args(&["--no-spawn", "--from-gui", "--wt-handoff", "--no-mouse"]);
    assert_eq!(strings(&args), ["--no-spawn", "--no-mouse"]);
}

#[test]
fn new_window_uses_w_new_otherwise_w_last() {
    assert_eq!(window(true), WtWindow::New);
    assert_eq!(window(false), WtWindow::Last);
}

#[test]
fn wt_last_tab_with_thread_and_profile() {
    let args = wt_for(&["--from-gui", "--thread", THREAD], false, Some(PROFILE));
    assert_eq!(
        args,
        [
            "-w",
            "last",
            "new-tab",
            "--profile",
            PROFILE,
            "--title",
            PROFILE,
            "-d",
            HOME,
            EXE,
            "--thread",
            THREAD,
            "--no-spawn",
            HANDOFF_ARG,
        ]
    );
}

#[test]
fn wt_new_window_without_thread_or_profile() {
    let args = wt_for(&["--from-gui", "--new-window"], true, None);
    assert_eq!(
        args,
        [
            "-w",
            "new",
            "new-tab",
            "--title",
            PROFILE,
            "-d",
            HOME,
            EXE,
            "--no-spawn",
            HANDOFF_ARG,
        ]
    );
}

#[test]
fn wt_new_window_with_thread_and_profile() {
    let args = wt_for(
        &["--from-gui", "--new-window", "--thread", THREAD],
        true,
        Some(PROFILE),
    );
    assert_eq!(&args[..5], ["-w", "new", "new-tab", "--profile", PROFILE]);
    assert!(args.ends_with(&[
        "--thread".to_owned(),
        THREAD.to_owned(),
        "--no-spawn".to_owned(),
        HANDOFF_ARG.to_owned(),
    ]));
}

#[test]
fn wt_last_tab_without_thread() {
    let args = wt_for(&["--from-gui"], false, Some(PROFILE));
    assert_eq!(&args[..2], ["-w", "last"]);
    assert!(!args.iter().any(|a| a == "--thread"));
    assert!(!args
        .iter()
        .any(|a| a == FROM_GUI_ARG || a == NEW_WINDOW_ARG));
}

/// 没有 WT 时开新控制台：参数同上但不带 `--wt-handoff`，`--new-window` 不起作用。
#[test]
fn new_console_command_line() {
    let args = relaunch_args(&["--from-gui", "--new-window", "--thread", THREAD]);
    assert_eq!(
        command_line(Path::new(EXE), &args),
        format!("\"{EXE}\" --thread {THREAD} --no-spawn")
    );
    let plain = relaunch_args(&["--from-gui"]);
    assert_eq!(
        command_line(Path::new(EXE), &plain),
        format!("\"{EXE}\" --no-spawn")
    );
}

#[test]
fn quotes_args_like_command_line_to_argv() {
    assert_eq!(quote_arg("plain"), "plain");
    assert_eq!(quote_arg(""), "\"\"");
    assert_eq!(quote_arg("a b"), "\"a b\"");
    assert_eq!(quote_arg(r#"say "hi""#), r#""say \"hi\"""#);
    assert_eq!(quote_arg(r"C:\dir with space\"), r#""C:\dir with space\\""#);
    assert_eq!(quote_arg(r#"a\"b"#), r#""a\\\"b""#);
}
