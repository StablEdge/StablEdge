use super::*;

const WT: &str = r"C:\Users\u\AppData\Local\Microsoft\WindowsApps\wt.exe";

/// 双击打开老式控制台：该转的情形。
fn double_click() -> HandoffInput {
    HandoffInput {
        legacy: true,
        console_processes: Some(1),
        already: false,
        no_wt: false,
    }
}

fn found() -> Option<PathBuf> {
    Some(PathBuf::from(WT))
}

#[test]
fn relaunches_when_double_clicked_in_legacy_console() {
    assert_eq!(
        decide(double_click(), found),
        Handoff::Relaunch(PathBuf::from(WT))
    );
}

#[test]
fn never_hands_off_twice() {
    let input = HandoffInput {
        already: true,
        ..double_click()
    };
    assert_eq!(decide(input, found), Handoff::Stay(Stay::AlreadyHandedOff));
}

#[test]
fn no_wt_flag_disables_handoff() {
    let input = HandoffInput {
        no_wt: true,
        ..double_click()
    };
    assert_eq!(decide(input, found), Handoff::Stay(Stay::Disabled));
}

#[test]
fn stays_when_not_legacy() {
    let input = HandoffInput {
        legacy: false,
        ..double_click()
    };
    assert_eq!(decide(input, found), Handoff::Stay(Stay::NotLegacy));
}

#[test]
fn stays_when_started_from_a_shell() {
    for processes in [Some(2), Some(3), None] {
        let input = HandoffInput {
            console_processes: processes,
            ..double_click()
        };
        assert_eq!(
            decide(input, found),
            Handoff::Stay(Stay::NotDoubleClicked),
            "{processes:?}"
        );
    }
}

#[test]
fn stays_without_windows_terminal() {
    assert_eq!(
        decide(double_click(), || None),
        Handoff::Stay(Stay::NoWindowsTerminal)
    );
}

#[test]
fn only_looks_for_wt_when_everything_else_says_go() {
    let input = HandoffInput {
        no_wt: true,
        ..double_click()
    };
    let looked = std::cell::Cell::new(false);
    let _ = decide(input, || {
        looked.set(true);
        None
    });
    assert!(!looked.get());
}

#[test]
fn recognises_handoff_marker() {
    assert!(already_handed_off(&["--no-spawn", HANDOFF_ARG], None));
    assert!(already_handed_off::<&str>(&[], Some(OsStr::new("1"))));
    assert!(!already_handed_off(&["--no-spawn"], None));
}

#[test]
fn candidates_start_with_windows_apps_then_path() {
    // 用不含盘符的目录名，Linux 上跑单测时 PATH 分隔符（冒号）不冲突。
    let path = std::env::join_paths(["bin_a", "bin_b"]).expect("join");
    let list = system_wt_candidates(Some(OsStr::new("local")), Some(path.as_os_str()));
    let expected = [
        Path::new("local")
            .join("Microsoft")
            .join("WindowsApps")
            .join("wt.exe"),
        Path::new("bin_a").join("wt.exe"),
        Path::new("bin_b").join("wt.exe"),
    ];
    assert_eq!(list, expected);
    assert!(system_wt_candidates(None, None).is_empty());
}

/// 随包便携版应在的位置：`<exe 所在目录>\wt\wt.exe`。
fn bundled_at(exe_dir: &str) -> PathBuf {
    Path::new(exe_dir).join(BUNDLED_WT_DIR).join("wt.exe")
}

#[test]
fn system_wt_comes_before_bundled_portable() {
    let path = std::env::join_paths(["bin_a"]).expect("join");
    let list = wt_candidates(
        Some(OsStr::new("local")),
        Some(path.as_os_str()),
        Some(Path::new("app")),
        Some(BUNDLED_WT_MIN_BUILD),
    );
    let expected = [
        Path::new("local")
            .join("Microsoft")
            .join("WindowsApps")
            .join("wt.exe"),
        Path::new("bin_a").join("wt.exe"),
        bundled_at("app"),
    ];
    assert_eq!(list, expected);
}

#[test]
fn bundled_portable_needs_build_19041() {
    let exe_dir = Some(Path::new("app"));
    assert_eq!(bundled_wt(exe_dir, Some(19041)), Some(bundled_at("app")));
    assert_eq!(bundled_wt(exe_dir, Some(22631)), Some(bundled_at("app")));
    assert_eq!(bundled_wt(exe_dir, Some(19040)), None);
    let list = wt_candidates(None, None, exe_dir, Some(19041));
    assert_eq!(list, [bundled_at("app")]);
}

#[test]
fn no_bundled_portable_below_19041() {
    let list = wt_candidates(
        Some(OsStr::new("local")),
        None,
        Some(Path::new("app")),
        Some(19040),
    );
    assert!(!list.contains(&bundled_at("app")), "{list:?}");
    assert_eq!(list.len(), 1);
    assert!(wt_candidates(None, None, Some(Path::new("app")), Some(19040)).is_empty());
}

#[test]
fn no_bundled_portable_when_build_unknown() {
    assert_eq!(bundled_wt(Some(Path::new("app")), None), None);
    assert!(wt_candidates(None, None, Some(Path::new("app")), None).is_empty());
}

#[test]
fn no_bundled_portable_when_exe_dir_unknown() {
    assert_eq!(bundled_wt(None, Some(BUNDLED_WT_MIN_BUILD)), None);
    assert!(wt_candidates(None, None, None, Some(BUNDLED_WT_MIN_BUILD)).is_empty());
}

#[test]
fn only_bundled_portable_without_local_app_data_and_path() {
    let list = wt_candidates(None, None, Some(Path::new("app")), Some(19045));
    assert_eq!(list, [bundled_at("app")]);
}

#[test]
fn bundled_portable_is_wt_exe_beside_tui_exe() {
    // 子目录名只认常量（桌面确认后可能改），这里不重复写死。
    let wt = bundled_wt(Some(Path::new("app")), Some(BUNDLED_WT_MIN_BUILD)).expect("bundled");
    assert_eq!(wt.file_name(), Some(OsStr::new(WT_EXE)));
    let dir = wt.parent().expect("wt dir");
    assert_eq!(dir.file_name(), Some(OsStr::new(BUNDLED_WT_DIR)));
    assert_eq!(dir.parent(), Some(Path::new("app")));
}

const EXE: &str = r"C:\Program Files\StablEdge\stabledge-tui.exe";
const CWD: &str = r"C:\work";

/// 双击转交的标签页：不带 `-w`，profile 按参数。
fn tab(window: Option<WtWindow>, profile: Option<&'static str>) -> WtTab<'static> {
    WtTab {
        window,
        profile,
        title: "StablEdge",
        cwd: Path::new(CWD),
        exe: Path::new(EXE),
    }
}

fn strings(args: Vec<OsString>) -> Vec<String> {
    args.iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn wt_args_keep_original_args_and_mark_handoff() {
    let args = strings(wt_args(&tab(None, None), &["--no-spawn", "a;b"]));
    assert_eq!(
        args,
        [
            "new-tab",
            "--title",
            "StablEdge",
            "-d",
            CWD,
            EXE,
            "--no-spawn",
            r"a\;b",
            HANDOFF_ARG,
        ]
    );
}

#[test]
fn wt_args_put_profile_after_new_tab() {
    let args = strings(wt_args(&tab(None, Some("StablEdge")), &["--no-spawn"]));
    assert_eq!(
        args,
        [
            "new-tab",
            "--profile",
            "StablEdge",
            "--title",
            "StablEdge",
            "-d",
            CWD,
            EXE,
            "--no-spawn",
            HANDOFF_ARG,
        ]
    );
}

#[test]
fn wt_args_choose_window_before_new_tab() {
    let new = strings(wt_args(&tab(Some(WtWindow::New), None), &["--no-spawn"]));
    assert_eq!(&new[..3], ["-w", "new", "new-tab"]);
    let last = strings(wt_args(
        &tab(Some(WtWindow::Last), Some("StablEdge")),
        &["--no-spawn"],
    ));
    assert_eq!(
        &last[..5],
        ["-w", "last", "new-tab", "--profile", "StablEdge"]
    );
    assert_eq!(last.last().map(String::as_str), Some(HANDOFF_ARG));
    // `/window`、Ctrl+N：发起者所在的窗口。
    let current = strings(wt_args(
        &tab(Some(WtWindow::Current), None),
        &["--no-spawn"],
    ));
    assert_eq!(&current[..3], ["-w", "0", "new-tab"]);
}

#[test]
fn wt_args_escape_separator_in_title_and_profile() {
    let odd = WtTab {
        profile: Some("a;b"),
        title: "c;d",
        ..tab(None, None)
    };
    let args = strings(wt_args(&odd, &[] as &[&str]));
    assert!(args.contains(&r"a\;b".to_owned()), "{args:?}");
    assert!(args.contains(&r"c\;d".to_owned()), "{args:?}");
}
