use super::*;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|arg| (*arg).to_owned()).collect()
}

#[test]
fn help_lists_every_entry_under_the_given_command() {
    let text = help_text("seme");
    assert!(text.contains(&usage("seme")), "{text}");
    assert!(usage("seme").starts_with("seme "));
    for entry in entries() {
        assert!(text.contains(&entry.usage), "{}", entry.usage);
        assert!(
            !entry.help.is_empty() && !entry.help.starts_with("tui:"),
            "{}",
            entry.usage
        );
    }
    assert_eq!(
        help_text("seme"),
        help_text("seme"),
        "同一个命令名，帮助一字不差"
    );
    assert!(!help_text("stabledge-tui").contains("seme"));
}

#[test]
fn the_gui_package_handles_only_the_headless_fronts_itself() {
    let local: Vec<String> = entries()
        .into_iter()
        .filter(|entry| entry.route == Route::Local)
        .map(|entry| entry.usage)
        .collect();
    assert_eq!(local, args(&[ACP_SUBCOMMAND, EXEC_SUBCOMMAND, VERSION_ARG]));
    for entry in entries() {
        let first = entry.usage.split_whitespace().next().unwrap().to_owned();
        assert_eq!(route(&[first]), entry.route, "{}", entry.usage);
    }
}

#[test]
fn route_looks_at_the_first_argument_only() {
    assert_eq!(route(&[]), Route::Forward, "不带参数是全屏");
    assert_eq!(route(&args(&["exec", "--help"])), Route::Local);
    assert_eq!(route(&args(&["--help"])), Route::Local);
    assert_eq!(route(&args(&["-h"])), Route::Local);
    assert_eq!(route(&args(&[path_env::SUBCOMMAND, "add"])), Route::Local);
    assert_eq!(route(&args(&["--thread", "t1"])), Route::Forward);
    assert_eq!(route(&args(&["--stop-host"])), Route::Forward);
    assert_eq!(route(&args(&["--no-spawn", "--version"])), Route::Forward);
    assert_eq!(route(&args(&["unknown"])), Route::Forward);
}
