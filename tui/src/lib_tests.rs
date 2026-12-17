//! 命令行解析、宿主来源决策（`decide`）的单测。

use super::*;

const DEFAULT: Options = Options {
    spawn: true,
    no_wt: false,
    no_mouse: false,
    from_gui: false,
    new_window: false,
    thread: None,
};

const THREAD: &str = "thread-0123abcd";

#[test]
fn parses_flags() {
    assert_eq!(Cli::parse(["--version"]), Cli::Version);
    assert_eq!(Cli::parse(["-h"]), Cli::Help);
    assert_eq!(Cli::parse(["--self-check"]), Cli::SelfCheck);
    let app_server = |spawn, print_schema| Cli::AppServer {
        spawn,
        print_schema,
    };
    assert_eq!(Cli::parse(["app-server"]), app_server(true, false));
    assert_eq!(
        Cli::parse(["app-server", "--no-spawn", "--version"]),
        app_server(false, false)
    );
    assert_eq!(
        Cli::parse(["app-server", "--print-schema"]),
        app_server(true, true)
    );
    // 只认第一个参数：别处出现的 app-server 不是子命令。
    assert!(matches!(
        Cli::parse(["--no-spawn", "app-server"]),
        Cli::Run(_)
    ));
    assert_eq!(Cli::parse(Vec::<String>::new()), Cli::Run(DEFAULT));
    assert_eq!(
        Cli::parse(["--no-spawn"]),
        Cli::Run(Options {
            spawn: false,
            ..DEFAULT
        })
    );
    assert_eq!(
        Cli::parse(["--no-wt"]),
        Cli::Run(Options {
            no_wt: true,
            ..DEFAULT
        })
    );
    assert_eq!(
        Cli::parse(["--no-mouse"]),
        Cli::Run(Options {
            no_mouse: true,
            ..DEFAULT
        })
    );
    // 转过一次的标记不是用户参数，忽略。
    assert_eq!(Cli::parse(["--wt-handoff"]), Cli::Run(DEFAULT));
}

#[test]
fn version_and_help_win_over_self_check() {
    assert_eq!(Cli::parse(["--self-check", "--version"]), Cli::Version);
    assert_eq!(Cli::parse(["--self-check", "--help"]), Cli::Help);
}

/// 已下线的 `--embedded` 不管和什么一起给都报错（版本、帮助除外），不会当成普通运行。
#[test]
fn embedded_flag_is_rejected_up_front() {
    assert_eq!(Cli::parse(["--embedded"]), Cli::EmbeddedRemoved);
    assert_eq!(
        Cli::parse(["--embedded", "--self-check"]),
        Cli::EmbeddedRemoved
    );
    assert_eq!(
        Cli::parse(["--no-spawn", "--embedded", "--from-gui"]),
        Cli::EmbeddedRemoved
    );
    assert_eq!(Cli::parse(["--embedded", "--version"]), Cli::Version);
}

#[test]
fn parses_stop_host_and_log_bundle() {
    assert_eq!(Cli::parse(["--stop-host"]), Cli::StopHost);
    assert_eq!(Cli::parse(["--log-bundle"]), Cli::LogBundle(None));
    assert_eq!(
        Cli::parse(["--log-bundle", "logs"]),
        Cli::LogBundle(Some("logs".into()))
    );
    // 后面跟的是别的开关：没给目录。
    assert_eq!(
        Cli::parse(["--log-bundle", "--no-wt"]),
        Cli::LogBundle(None)
    );
    assert_eq!(Cli::parse(["--stop-host", "--help"]), Cli::Help);
}

#[test]
fn parses_remove_wt_profile() {
    assert_eq!(Cli::parse(["--remove-wt-profile"]), Cli::RemoveWtProfile);
    assert_eq!(
        Cli::parse(["--remove-wt-profile", "--version"]),
        Cli::Version
    );
}

/// `Run` 里的选项；不是 `Run` 时让单测失败。
fn run_options<const N: usize>(args: [&str; N]) -> Options {
    match Cli::parse(args) {
        Cli::Run(options) => options,
        other => panic!("not a run: {other:?}"),
    }
}

#[test]
fn parses_thread_with_space_or_equals() {
    assert_eq!(
        run_options(["--thread", THREAD]).thread.as_deref(),
        Some(THREAD)
    );
    let inline = format!("--thread={THREAD}");
    assert_eq!(
        run_options([inline.as_str()]).thread.as_deref(),
        Some(THREAD)
    );
    let with_others = run_options(["--no-mouse", "--thread", THREAD, "--no-wt"]);
    assert_eq!(with_others.thread.as_deref(), Some(THREAD));
    assert!(with_others.no_mouse && with_others.no_wt);
}

#[test]
fn thread_needs_a_value() {
    assert_eq!(run_options(["--thread"]).thread, None);
    assert_eq!(run_options(["--thread", "--no-wt"]).thread, None);
    assert_eq!(run_options(["--thread="]).thread, None);
    assert_eq!(run_options(["--thread", ""]).thread, None);
}

#[test]
fn from_gui_implies_no_spawn() {
    let options = run_options(["--from-gui", "--thread", THREAD, "--new-window"]);
    assert_eq!(
        options,
        Options {
            spawn: false,
            from_gui: true,
            new_window: true,
            thread: Some(THREAD.to_owned()),
            ..DEFAULT
        }
    );
    assert!(!run_options(["--from-gui"]).new_window);
}

#[test]
fn version_line_uses_the_given_version() {
    assert_eq!(version_line("0.4.6"), "stabledge-tui 0.4.6");
}

#[test]
fn running_host_wins() {
    assert_eq!(
        decide(&DEFAULT, HostState::Ready, false),
        HostPlan::External(Fallback::Fail)
    );
    assert_eq!(
        decide(&DEFAULT, HostState::Ready, true),
        HostPlan::External(Fallback::Fail)
    );
    // 版本谈不拢：不起宿主，照旧连一次拿升级提示。
    assert_eq!(
        decide(&DEFAULT, HostState::Incompatible, true),
        HostPlan::External(Fallback::Fail)
    );
}

#[test]
fn legacy_host_is_never_started_over() {
    let no_spawn = Options {
        spawn: false,
        ..DEFAULT
    };
    for options in [DEFAULT, no_spawn] {
        for external in [true, false] {
            assert_eq!(
                decide(&options, HostState::OldGui, external),
                HostPlan::External(Fallback::Occupied)
            );
        }
    }
}

#[test]
fn spawns_installed_host_or_gives_up() {
    assert_eq!(
        decide(&DEFAULT, HostState::Absent, true),
        HostPlan::External(Fallback::Spawn)
    );
    assert_eq!(decide(&DEFAULT, HostState::Absent, false), HostPlan::NoHost);
}

#[test]
fn no_spawn_never_starts_a_host() {
    let options = Options {
        spawn: false,
        ..DEFAULT
    };
    assert_eq!(
        decide(&options, HostState::Absent, true),
        HostPlan::External(Fallback::Fail)
    );
}
