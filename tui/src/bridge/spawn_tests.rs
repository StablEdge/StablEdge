use super::*;
use std::ffi::OsStr;

fn dir() -> PathBuf {
    PathBuf::from("pkg")
}

fn only(names: &'static [&'static str]) -> impl Fn(&Path) -> bool {
    move |path: &Path| {
        path.file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| names.contains(&name))
    }
}

/// Windows / macOS 的找法：只认 `stabledge-host`，找不到退到图形版。
fn with_gui() -> HostSearch {
    HostSearch {
        terminal_hosts: vec![HEADLESS_HOST_NAME.to_owned()],
        allow_gui_fallback: true,
    }
}

fn pick(
    env: Option<PathBuf>,
    dir: Option<&Path>,
    exists: impl Fn(&Path) -> bool,
) -> Option<HostExe> {
    choose_in(&with_gui(), env, dir, exists)
}

#[test]
fn headless_host_beats_the_desktop_app_in_the_same_folder() {
    let both = pick(
        None,
        Some(&dir()),
        only(&[HEADLESS_HOST_NAME, GUI_HOST_NAME]),
    );
    assert_eq!(
        both,
        Some(HostExe {
            path: dir().join(HEADLESS_HOST_NAME),
            kind: HostKind::Headless,
        })
    );
    let gui_only = pick(None, Some(&dir()), only(&[GUI_HOST_NAME])).expect("图形版");
    assert_eq!(gui_only.kind, HostKind::Gui);
    assert_eq!(gui_only.path, dir().join(GUI_HOST_NAME));
    assert_eq!(pick(None, Some(&dir()), only(&[])), None);
    assert_eq!(pick(None, None, only(&[HEADLESS_HOST_NAME])), None);
}

#[test]
fn without_gui_fallback_only_terminal_hosts_are_found_in_list_order() {
    let search = HostSearch {
        terminal_hosts: vec!["stabledge-me-host".into(), "stabledge-host".into()],
        allow_gui_fallback: false,
    };
    let picked = choose_in(
        &search,
        None,
        Some(&dir()),
        only(&["stabledge-host", "stabledge-me-host", GUI_HOST_NAME]),
    );
    assert_eq!(
        picked.map(|exe| exe.path),
        Some(dir().join("stabledge-me-host"))
    );
    let dev = choose_in(&search, None, Some(&dir()), only(&["stabledge-host"]));
    assert_eq!(dev.map(|exe| exe.kind), Some(HostKind::Headless));
    assert_eq!(
        choose_in(&search, None, Some(&dir()), only(&[GUI_HOST_NAME])),
        None
    );
    let named = Path::new("bin").join("stabledge-me-host");
    assert_eq!(kind_in(&search, &named), HostKind::Headless);
}

#[test]
fn display_name_is_the_first_terminal_host_without_extension() {
    let search = HostSearch {
        terminal_hosts: vec!["stabledge-me-host".into(), "stabledge-host".into()],
        allow_gui_fallback: false,
    };
    assert_eq!(display_name_in(&search), "stabledge-me-host");
    let windows = HostSearch {
        terminal_hosts: vec!["stabledge-host.exe".into()],
        allow_gui_fallback: true,
    };
    assert_eq!(display_name_in(&windows), "stabledge-host");
    let empty = HostSearch {
        terminal_hosts: Vec::new(),
        allow_gui_fallback: true,
    };
    assert!(HEADLESS_HOST_NAME.starts_with(&display_name_in(&empty)));
    assert!(!terminal_host_display_name().is_empty());
}

#[test]
fn this_platform_search_matches_the_agreement() {
    let search = host_search();
    assert!(!search.terminal_hosts.is_empty());
    // Linux 从不退到图形版；其他平台只认 stabledge-host、可以退。
    assert_eq!(search.allow_gui_fallback, !cfg!(target_os = "linux"));
    if !cfg!(target_os = "linux") {
        assert_eq!(search, with_gui());
    }
}

#[test]
fn env_override_wins_unchecked_and_kind_follows_file_name() {
    let headless = dir().join(HEADLESS_HOST_NAME);
    let picked = pick(Some(headless.clone()), Some(&dir()), only(&[])).expect("环境变量");
    assert_eq!(picked.path, headless);
    assert_eq!(picked.kind, HostKind::Headless);
    let other = PathBuf::from("custom").join(GUI_HOST_NAME);
    let picked = pick(Some(other), Some(&dir()), only(&[HEADLESS_HOST_NAME])).expect("环境变量");
    assert_eq!(picked.kind, HostKind::Gui);
    // 给了空值等于没给。
    let picked = pick(Some(PathBuf::new()), Some(&dir()), only(&[GUI_HOST_NAME]));
    assert_eq!(picked.map(|exe| exe.kind), Some(HostKind::Gui));
}

#[cfg(windows)]
#[test]
fn windows_file_names_ignore_case() {
    let search = host_search();
    assert_eq!(
        kind_in(&search, Path::new(r"C:\x\Stabledge-Host.EXE")),
        HostKind::Headless
    );
    assert_eq!(
        kind_in(&search, Path::new(r"C:\x\stabledge-host")),
        HostKind::Gui
    );
}

fn args(command: &Command) -> Vec<String> {
    command
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

fn removes_install_source(command: &Command) -> bool {
    command
        .get_envs()
        .any(|(key, value)| key == OsStr::new(crate::update::INSTALL_SOURCE_ENV) && value.is_none())
}

#[test]
fn only_the_desktop_app_gets_headless_flag_and_loses_install_source() {
    let host_command = |exe: HostExe| {
        let mut command = Command::new(&exe.path);
        configure_host(&exe, &mut command);
        command
    };
    let headless = host_command(HostExe {
        path: dir().join(HEADLESS_HOST_NAME),
        kind: HostKind::Headless,
    });
    assert!(args(&headless).is_empty());
    assert!(!removes_install_source(&headless));
    let gui = host_command(HostExe {
        path: dir().join(GUI_HOST_NAME),
        kind: HostKind::Gui,
    });
    assert_eq!(args(&gui), [HEADLESS_ARG]);
    assert!(removes_install_source(&gui));
}

#[test]
fn self_check_command_is_only_the_flag_and_root_for_both_kinds() {
    let root = dir().join("stabledge-tui-self-check-1-2");
    let removes = |command: &Command, name: &str| {
        command
            .get_envs()
            .any(|(key, value)| key == OsStr::new(name) && value.is_none())
    };
    for (name, kind) in [
        (HEADLESS_HOST_NAME, HostKind::Headless),
        (GUI_HOST_NAME, HostKind::Gui),
    ] {
        let command = self_check_command(
            &HostExe {
                path: dir().join(name),
                kind,
            },
            &root,
        );
        let expected = [OsStr::new(SELF_CHECK_HOST_ARG), root.as_os_str()];
        assert_eq!(command.get_args().collect::<Vec<_>>(), expected);
        assert!(removes(&command, BRIDGE_FILE_ENV));
        assert!(removes(&command, E2E_DATA_DIR_ENV));
        assert_eq!(removes_install_source(&command), kind == HostKind::Gui);
    }
}

#[test]
fn exit_codes_decide_whether_to_keep_waiting() {
    assert_eq!(classify_exit(None), EarlyExit::KeepWaiting);
    assert_eq!(classify_exit(Some(Some(0))), EarlyExit::KeepWaiting);
    assert_eq!(classify_exit(Some(Some(75))), EarlyExit::Locked);
    assert_eq!(
        classify_exit(Some(Some(76))),
        EarlyExit::Stop(t(SCHEMA_NEWER_KEY))
    );
    // 沙箱目录没登记：具名提示，不当成笼统的「提前退出」。
    assert_eq!(
        classify_exit(Some(Some(77))),
        EarlyExit::Stop(t(SANDBOX_UNREGISTERED_KEY))
    );
    assert_ne!(t(SANDBOX_UNREGISTERED_KEY), t!(EXITED_EARLY_KEY, code = 77));
    assert_eq!(
        classify_exit(Some(Some(3))),
        EarlyExit::Stop(t!(EXITED_EARLY_KEY, code = 3))
    );
    assert_eq!(
        classify_exit(Some(None)),
        EarlyExit::Stop(t!(EXITED_EARLY_KEY, code = NO_EXIT_CODE))
    );
}

#[test]
fn nothing_spawned_means_keep_waiting() {
    assert_eq!(poll_spawned(&mut None), EarlyExit::KeepWaiting);
}

#[test]
fn fallback_spawn_tells_the_host_it_could_not_break_away() {
    let mut command = Command::new("x");
    mark_no_breakaway(&mut command);
    let envs: Vec<_> = command.get_envs().collect();
    assert_eq!(
        envs,
        [(
            OsStr::new(NO_BREAKAWAY_ENV),
            Some(OsStr::new(NO_BREAKAWAY_VALUE))
        )]
    );
    assert_eq!(NO_BREAKAWAY_ENV, "STABLEDGE_HOST_SPAWN_NO_BREAKAWAY");
    assert_eq!(NO_BREAKAWAY_VALUE, "1");
}
