use super::*;

/// 旧实现用过的端口开关前缀；新实现的参数里一个都不能出现。
const PORT_SWITCH_PREFIX: &str = "--remote-debugging-port";
/// Windows 专用的句柄传递开关；我们走 CRT fd 3/4，不用它（旧版 Edge 不认、失败不回退）。
const IO_PIPES_SWITCH_PREFIX: &str = "--remote-debugging-io-pipes";
/// Chromium 开端口时写入 profile 根目录的端口文件名，管道模式下不应再出现在参数里。
const PORT_FILE_NAME: &str = "DevToolsActivePort";

fn assert_pipe_only(args: &[String]) {
    assert_eq!(
        args.iter().filter(|a| a.as_str() == PIPE_SWITCH).count(),
        1,
        "exactly one pipe switch: {args:?}"
    );
    assert!(
        !args.iter().any(|a| a.starts_with(PORT_SWITCH_PREFIX)),
        "no TCP debugging port may be opened: {args:?}"
    );
    assert!(
        !args.iter().any(|a| a.starts_with(IO_PIPES_SWITCH_PREFIX)),
        "handles travel through CRT fd 3/4, not io-pipes: {args:?}"
    );
    assert!(!args.iter().any(|a| a.contains(PORT_FILE_NAME)));
    // 以管理员身份运行时若放任降权重启，新进程拿不到管道句柄，启动必然失败。
    assert!(args.iter().any(|a| a == NO_DE_ELEVATE_SWITCH));
    assert!(args.iter().any(|a| a.starts_with("--user-data-dir=")));
}

#[test]
fn headless_args_use_the_pipe_and_never_a_port() {
    let args = build_args(Path::new("C:/p/edge"), EdgeMode::Headless);
    assert_eq!(args[0], "--headless=new");
    assert_pipe_only(&args);
    assert!(!args.iter().any(|a| a.starts_with("--window-position")));
}

#[test]
fn offscreen_args_drop_headless_and_position_window() {
    let args = build_args(Path::new("C:/p/edge"), EdgeMode::WindowedOffscreen);
    assert!(!args.iter().any(|a| a.starts_with("--headless")));
    assert!(args.iter().any(|a| a == "--window-position=-32000,-32000"));
    assert_pipe_only(&args);
}

#[test]
fn the_initial_page_is_blank_and_comes_last() {
    for mode in [EdgeMode::Headless, EdgeMode::WindowedOffscreen] {
        let args = build_args(Path::new("C:/p/edge"), mode);
        assert_eq!(args.last().map(String::as_str), Some("about:blank"));
    }
}

/// macOS 必须带 `--use-mock-keychain`（否则可能弹钥匙串授权框）；Windows 不带，行为不变。
/// mac 分支专属用例（保护清单 M3）。
#[test]
fn mock_keychain_flag_is_macos_only() {
    for mode in [EdgeMode::Headless, EdgeMode::WindowedOffscreen] {
        let args = build_args(Path::new("/p/edge"), mode);
        let has = args.iter().any(|a| a == "--use-mock-keychain");
        assert_eq!(has, cfg!(target_os = "macos"), "{mode:?}");
        assert_eq!(args.last().map(String::as_str), Some("about:blank"));
    }
}

#[test]
fn startup_args_turn_on_stderr_logging() {
    for mode in [EdgeMode::Headless, EdgeMode::WindowedOffscreen] {
        let args = build_args(Path::new("C:/p/edge"), mode);
        assert!(args.iter().any(|a| a == LOGGING_SWITCH), "{args:?}");
        assert!(args.iter().any(|a| a == LOG_VERBOSITY_SWITCH), "{args:?}");
        assert_eq!(args.last().map(String::as_str), Some("about:blank"));
    }
}

#[test]
fn the_fallback_profile_dir_is_a_sibling_and_starts_out_empty() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("thread-42");
    let fallback = fallback_profile_dir(&profile);
    assert_eq!(fallback.parent(), profile.parent());
    assert_ne!(fallback, profile);

    // 上一轮重试的残留必须清掉，否则「换个干净目录」就名不副实。
    std::fs::create_dir_all(&fallback).unwrap();
    std::fs::write(fallback.join("Last Version"), "999.0.0.0").unwrap();
    assert!(!fallback_profile_dir(&profile).exists());
}

#[test]
fn read_tail_keeps_the_end_of_the_log_on_one_line() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join(STDERR_LOG);
    assert_eq!(read_tail(&log), "", "missing log must not be an error");

    std::fs::write(&log, "first\n\n  second  \nthird\n").unwrap();
    assert_eq!(read_tail(&log), "first | second | third");

    let long = "x".repeat(STDERR_TAIL_BYTES * 2);
    std::fs::write(&log, &long).unwrap();
    assert_eq!(read_tail(&log).len(), STDERR_TAIL_BYTES);
}

#[test]
fn known_chromium_exit_codes_are_explained() {
    use super::super::codes::explain;
    // 0 = 正常退出（移交给同 profile 实例、更新挂起后重启成新版、降权重启都会归一成它）；
    // 21 = PROCESS_NOTIFIED，较旧的 Edge 不归一时原样报这个码。
    assert!(explain(0).is_some());
    assert!(explain(21).is_some());
    assert!(explain(-1073741819).is_none());
}
