//! `self_pids.rs` 的单测：父进程链、排除集合的计算（按窗口 / 按进程 / 退回路径）与判定。

use super::*;

fn table(rows: &[(u32, u32, &str)]) -> HashMap<u32, ProcessEntry> {
    rows.iter()
        .map(|(pid, parent, image)| {
            (
                *pid,
                ProcessEntry {
                    parent: *parent,
                    image: (*image).into(),
                },
            )
        })
        .collect()
}

fn window(hwnd: i64, pid: u32) -> WindowInfo {
    WindowInfo {
        hwnd,
        title: format!("w{hwnd}"),
        process_name: "host.exe".into(),
        pid,
        width: 800,
        height: 600,
        minimized: false,
    }
}

/// 进程号：终端版、shell、终端宿主（多窗口进程）、伪控制台进程。
const CLIENT: u32 = 40;
const SHELL: u32 = 30;
const HOST: u32 = 20;
const PTY: u32 = 60;
/// 窗口句柄：伪控制台窗口、终端版所在的宿主窗口 A、同一宿主的另一扇窗口 B。
const PSEUDO: i64 = 500;
const WINDOW_A: i64 = 700;
const WINDOW_B: i64 = 800;

fn pseudo_console() -> ConsoleWindow {
    ConsoleWindow {
        hwnd: PSEUDO,
        pid: PTY,
        root_hwnd: WINDOW_A,
        root_pid: HOST,
    }
}

#[test]
fn the_chain_walks_up_to_the_terminal_host() {
    let t = table(&[
        (40, 30, "stabledge-tui.exe"),
        (30, 20, "pwsh.exe"),
        (20, 10, "WindowsTerminal.exe"),
        (10, 4, "svchost.exe"),
        (4, 0, "System"),
    ]);
    assert_eq!(ancestor_chain(40, &t), vec![40, 30, 20, 10, 4]);
}

#[test]
fn the_desktop_shell_stops_the_walk_and_is_not_collected() {
    let t = table(&[
        (40, 30, "stabledge-tui.exe"),
        (30, 20, "cmd.exe"),
        (20, 1, "EXPLORER.EXE"),
    ]);
    assert_eq!(ancestor_chain_until(40, &t, &WINDOWS_STOPS), vec![40, 30]);
}

#[test]
fn on_linux_the_user_service_manager_stops_the_walk() {
    // 终端模拟器由 `systemd --user` 拉起：收到终端模拟器为止。
    let t = table(&[
        (40, 30, "stabledge-tui"),
        (30, 20, "bash"),
        (20, 900, "gnome-terminal-"),
        (900, 1, "systemd"),
        (1, 0, "systemd"),
    ]);
    assert_eq!(ancestor_chain_until(40, &t, &LINUX_STOPS), vec![40, 30, 20]);
}

#[test]
fn on_linux_pid_1_stops_the_walk_whatever_its_name() {
    let t = table(&[
        (40, 30, "stabledge-tui"),
        (30, 20, "sh"),
        (20, 1, "xterm"),
        (1, 0, "init"),
    ]);
    assert_eq!(ancestor_chain_until(40, &t, &LINUX_STOPS), vec![40, 30, 20]);
    // Windows 的名单里没有 pid 1，行为不变。
    assert_eq!(
        ancestor_chain_until(40, &t, &WINDOWS_STOPS),
        vec![40, 30, 20, 1]
    );
}

#[test]
fn on_linux_the_terminal_window_falls_back_to_excluding_its_process() {
    // X11 上拿不到所有者链根窗口：终端窗口按窗口排除，它的进程（终端模拟器）按进程排除。
    let terminal = ConsoleWindow {
        hwnd: WINDOW_A,
        pid: HOST,
        root_hwnd: 0,
        root_pid: 0,
    };
    let exclusion = exclusion_from(&[CLIENT, SHELL], Some(terminal));
    assert_eq!(exclusion.hwnds, HashSet::from([WINDOW_A]));
    assert_eq!(exclusion.pids, HashSet::from([CLIENT, SHELL, HOST]));
    assert!(exclusion.excludes(&window(WINDOW_B, HOST)));
}

#[test]
fn exited_parents_and_cycles_end_the_chain() {
    let gone = table(&[(40, 99, "stabledge-tui.exe")]);
    assert_eq!(ancestor_chain(40, &gone), vec![40]);
    // PID 复用可能让父链绕回来。
    let cycle = table(&[(40, 30, "a.exe"), (30, 40, "b.exe")]);
    assert_eq!(ancestor_chain(40, &cycle), vec![40, 30]);
    assert_eq!(ancestor_chain(7, &HashMap::new()), vec![7]);
}

#[test]
fn the_chain_is_bounded() {
    let rows: Vec<(u32, u32, &str)> = (1..200).map(|pid| (pid + 1, pid, "x.exe")).collect();
    let t = table(&rows);
    assert_eq!(ancestor_chain(200, &t).len(), MAX_ANCESTOR_DEPTH);
}

#[test]
fn no_client_info_means_nothing_to_exclude() {
    assert!(collect_blocking(ClientInfo::default()).is_empty());
    assert!(exclusion_from(&[], None).is_empty());
}

#[test]
fn a_multi_window_host_is_excluded_by_window_not_by_process() {
    // 终端宿主在父链上：它只按窗口排除，从父链里减掉。
    let exclusion = exclusion_from(&[CLIENT, SHELL, HOST], Some(pseudo_console()));
    assert_eq!(exclusion.hwnds, HashSet::from([PSEUDO, WINDOW_A]));
    assert_eq!(exclusion.pids, HashSet::from([CLIENT, SHELL, PTY]));
    assert!(exclusion.excludes(&window(WINDOW_A, HOST)));
    assert!(
        !exclusion.excludes(&window(WINDOW_B, HOST)),
        "the host's other windows stay watchable"
    );
}

#[test]
fn a_host_off_the_parent_chain_is_still_excluded_by_its_window() {
    // 经「默认终端」接管启动时宿主不在父链上，只能靠控制台窗口的根窗口认出来。
    let exclusion = exclusion_from(&[CLIENT, SHELL], Some(pseudo_console()));
    assert_eq!(exclusion.hwnds, HashSet::from([PSEUDO, WINDOW_A]));
    assert_eq!(exclusion.pids, HashSet::from([CLIENT, SHELL, PTY]));
    assert!(exclusion.excludes(&window(WINDOW_A, HOST)));
    assert!(!exclusion.excludes(&window(WINDOW_B, HOST)));
}

#[test]
fn a_classic_console_window_is_its_own_root() {
    let console = ConsoleWindow {
        hwnd: WINDOW_A,
        pid: PTY,
        root_hwnd: WINDOW_A,
        root_pid: PTY,
    };
    let exclusion = exclusion_from(&[CLIENT, SHELL], Some(console));
    assert_eq!(exclusion.hwnds, HashSet::from([WINDOW_A]));
    assert_eq!(exclusion.pids, HashSet::from([CLIENT, SHELL]));
    assert!(exclusion.excludes(&window(WINDOW_A, PTY)));
}

#[test]
fn an_unknown_root_falls_back_to_excluding_by_process() {
    let no_root = ConsoleWindow {
        root_hwnd: 0,
        root_pid: 0,
        ..pseudo_console()
    };
    let exclusion = exclusion_from(&[CLIENT, SHELL, HOST], Some(no_root));
    assert_eq!(exclusion.hwnds, HashSet::from([PSEUDO]));
    assert_eq!(exclusion.pids, HashSet::from([CLIENT, SHELL, HOST, PTY]));
    assert!(
        exclusion.excludes(&window(WINDOW_B, HOST)),
        "rather exclude too much"
    );
    // 根窗口有了但查不到所属进程：同样退回，根窗口本身也按窗口排除。
    let no_root_pid = ConsoleWindow {
        root_pid: 0,
        ..pseudo_console()
    };
    let exclusion = exclusion_from(&[CLIENT, SHELL, HOST], Some(no_root_pid));
    assert_eq!(exclusion.hwnds, HashSet::from([PSEUDO, WINDOW_A]));
    assert!(exclusion.pids.contains(&HOST));
}

#[test]
fn without_a_console_window_only_the_parent_chain_counts() {
    let exclusion = exclusion_from(&[CLIENT, SHELL, HOST], None);
    assert!(exclusion.hwnds.is_empty());
    assert_eq!(exclusion.pids, HashSet::from([CLIENT, SHELL, HOST]));
    assert!(exclusion.excludes(&window(WINDOW_B, HOST)));
    assert!(!exclusion.excludes(&window(WINDOW_B, 99)));
}

#[test]
fn zero_ids_are_never_collected() {
    let dead = ConsoleWindow {
        hwnd: PSEUDO,
        pid: 0,
        root_hwnd: 0,
        root_pid: 0,
    };
    let exclusion = exclusion_from(&[CLIENT], Some(dead));
    assert!(!exclusion.pids.contains(&0));
    assert!(!exclusion.hwnds.contains(&0));
}
