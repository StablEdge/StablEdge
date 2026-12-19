//! 浏览器子进程的启动参数（从 [`super::process`] 拆出；写 stderr 日志的开关见 [`Flavor::stderr_log_args`]）。
//!
//! 各种 Chromium 系浏览器共用同一套参数，只有 [`Flavor::pipe_guard_args`]、
//! [`Flavor::vendor_args`]、[`Flavor::platform_args`] 那几个因浏览器而异。

use super::flavor::{Flavor, CURRENT};
use super::process::EdgeMode;
use std::path::Path;

/// 管道模式开关：Chromium 从 CRT fd 3 读、往 fd 4 写，消息以 `\0` 结尾。
pub(super) const PIPE_SWITCH: &str = "--remote-debugging-pipe";
/// 屏外真实窗口的位置（Windows 虚拟桌面坐标范围之外）。
pub(super) const OFFSCREEN_POSITION: (i32, i32) = (-32000, -32000);
/// 默认视口。
pub(super) const WINDOW_SIZE: (u32, u32) = (1280, 800);

/// 生成当前平台那种浏览器的启动参数。
pub(super) fn build_args(profile_dir: &Path, mode: EdgeMode) -> Vec<String> {
    args_for(&CURRENT, profile_dir, mode)
}

fn args_for(flavor: &Flavor, profile_dir: &Path, mode: EdgeMode) -> Vec<String> {
    let mut args = vec![PIPE_SWITCH.to_string()];
    args.extend(flavor.pipe_guard_args.iter().map(|arg| arg.to_string()));
    args.extend([
        format!("--user-data-dir={}", profile_dir.display()),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-sync".to_string(),
        "--disable-extensions".to_string(),
        "--disable-background-networking".to_string(),
        "--disable-component-update".to_string(),
    ]);
    args.extend(flavor.vendor_args.iter().map(|arg| arg.to_string()));
    args.extend(flavor.platform_args.iter().map(|arg| arg.to_string()));
    args.extend([
        "--disable-blink-features=AutomationControlled".to_string(),
        format!("--window-size={},{}", WINDOW_SIZE.0, WINDOW_SIZE.1),
    ]);
    args.extend(flavor.stderr_log_args.iter().map(|arg| arg.to_string()));
    match mode {
        EdgeMode::Headless => args.insert(0, "--headless=new".to_string()),
        EdgeMode::WindowedOffscreen => {
            args.push(format!(
                "--window-position={},{}",
                OFFSCREEN_POSITION.0, OFFSCREEN_POSITION.1
            ));
        }
        // 用户看得见的窗口：不无头，也不指定位置，摆哪由桌面系统定。
        EdgeMode::Visible => {}
    }
    // 初始页固定 about:blank：保证进程有一个存活 target，业务标签由 CDP 另建。
    args.push("about:blank".to_string());
    args
}

#[cfg(test)]
mod tests {
    use super::super::flavor::{BASIC_PASSWORD_STORE_SWITCH, CHROME, EDGE, NO_DE_ELEVATE_SWITCH};
    use super::*;

    const PROFILE: &str = "C:/p/edge";
    const FLAVORS: [Flavor; 2] = [EDGE, CHROME];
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
        assert!(args.iter().any(|a| a.starts_with("--user-data-dir=")));
    }

    #[test]
    fn headless_args_use_the_pipe_and_never_a_port() {
        for flavor in FLAVORS {
            let args = args_for(&flavor, Path::new(PROFILE), EdgeMode::Headless);
            assert_eq!(args[0], "--headless=new");
            assert_pipe_only(&args);
            assert!(!args.iter().any(|a| a.starts_with("--window-position")));
        }
    }

    #[test]
    fn offscreen_args_drop_headless_and_position_window() {
        for flavor in FLAVORS {
            let args = args_for(&flavor, Path::new(PROFILE), EdgeMode::WindowedOffscreen);
            assert!(!args.iter().any(|a| a.starts_with("--headless")));
            assert!(args.iter().any(|a| a == "--window-position=-32000,-32000"));
            assert_pipe_only(&args);
        }
    }

    #[test]
    fn the_initial_page_is_blank_and_comes_last() {
        for flavor in FLAVORS {
            for mode in [
                EdgeMode::Headless,
                EdgeMode::WindowedOffscreen,
                EdgeMode::Visible,
            ] {
                let args = args_for(&flavor, Path::new(PROFILE), mode);
                assert_eq!(args.last().map(String::as_str), Some("about:blank"));
            }
        }
    }

    /// 专用 Chrome：看得见的普通窗口，照样只走管道、不开端口；除了没有无头开关，和无头的参数一样。
    #[test]
    fn visible_args_are_the_headless_ones_without_the_headless_switch() {
        for flavor in FLAVORS {
            let args = args_for(&flavor, Path::new(PROFILE), EdgeMode::Visible);
            assert!(!args.iter().any(|a| a.starts_with("--headless")));
            assert!(!args.iter().any(|a| a.starts_with("--window-position")));
            assert_pipe_only(&args);
            let headless = args_for(&flavor, Path::new(PROFILE), EdgeMode::Headless);
            assert_eq!(args, headless[1..]);
        }
    }

    /// 按浏览器分参数之前 Edge 的无头参数：一个不多、一个不少、顺序不变。
    #[test]
    fn edge_headless_args_are_unchanged() {
        let args = args_for(&EDGE, Path::new(PROFILE), EdgeMode::Headless);
        assert_eq!(
            args,
            [
                "--headless=new",
                "--remote-debugging-pipe",
                "--do-not-de-elevate",
                "--user-data-dir=C:/p/edge",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-sync",
                "--disable-extensions",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-features=msEdgeSidebarV2,msHubApps,msEdgeShoppingAssist",
                "--disable-blink-features=AutomationControlled",
                "--window-size=1280,800",
                "--enable-logging=stderr",
                "--v=0",
                "about:blank",
            ]
        );
    }

    /// Edge 把自己的日志写进 stderr，启动失败时才有线索；Linux 上的 Chrome 保持不加。
    #[test]
    fn startup_args_turn_on_stderr_logging() {
        use super::super::flavor::{LOGGING_SWITCH, LOG_VERBOSITY_SWITCH};
        for mode in [EdgeMode::Headless, EdgeMode::WindowedOffscreen] {
            let args = args_for(&EDGE, Path::new(PROFILE), mode);
            assert!(args.iter().any(|a| a == LOGGING_SWITCH), "{args:?}");
            assert!(args.iter().any(|a| a == LOG_VERBOSITY_SWITCH), "{args:?}");
            assert_eq!(args.last().map(String::as_str), Some("about:blank"));

            let chrome = args_for(&CHROME, Path::new(PROFILE), mode);
            assert!(!chrome
                .iter()
                .any(|a| a == LOGGING_SWITCH || a == LOG_VERBOSITY_SWITCH));
        }
    }

    /// 以管理员身份运行时若放任降权重启，新进程拿不到管道句柄，启动必然失败。
    #[test]
    fn edge_keeps_the_no_de_elevate_switch_right_after_the_pipe_switch() {
        let args = args_for(&EDGE, Path::new(PROFILE), EdgeMode::WindowedOffscreen);
        assert_eq!(args[0], PIPE_SWITCH);
        assert_eq!(args[1], NO_DE_ELEVATE_SWITCH);
    }

    #[test]
    fn chrome_and_edge_differ_only_by_their_own_switches() {
        fn edge_only(arg: &str) -> bool {
            EDGE.pipe_guard_args.contains(&arg)
                || EDGE.vendor_args.contains(&arg)
                || EDGE.stderr_log_args.contains(&arg)
        }
        fn chrome_only(arg: &str) -> bool {
            CHROME.platform_args.contains(&arg)
        }
        let edge = args_for(&EDGE, Path::new(PROFILE), EdgeMode::Headless);
        let chrome = args_for(&CHROME, Path::new(PROFILE), EdgeMode::Headless);
        assert_eq!(edge.iter().filter(|arg| edge_only(arg)).count(), 4);
        assert_eq!(chrome.iter().filter(|arg| chrome_only(arg)).count(), 1);
        assert!(!chrome.iter().any(|arg| edge_only(arg)));
        assert!(!edge.iter().any(|arg| arg.starts_with("--password-store")));
        let edge_without_its_own: Vec<String> =
            edge.into_iter().filter(|arg| !edge_only(arg)).collect();
        let chrome_without_its_own: Vec<String> =
            chrome.into_iter().filter(|arg| !chrome_only(arg)).collect();
        assert_eq!(chrome_without_its_own, edge_without_its_own);
    }

    /// Linux 上 Chrome 不找系统钥匙串：每种模式都恰好带一次，且在初始页之前。
    #[test]
    fn chrome_always_uses_the_basic_password_store_before_the_initial_page() {
        for mode in [
            EdgeMode::Headless,
            EdgeMode::WindowedOffscreen,
            EdgeMode::Visible,
        ] {
            let args = args_for(&CHROME, Path::new(PROFILE), mode);
            let positions: Vec<usize> = args
                .iter()
                .enumerate()
                .filter(|(_, arg)| arg.as_str() == BASIC_PASSWORD_STORE_SWITCH)
                .map(|(index, _)| index)
                .collect();
            assert_eq!(
                positions.len(),
                1,
                "exactly one password-store switch: {args:?}"
            );
            assert_eq!(args.last().map(String::as_str), Some("about:blank"));
            assert!(
                positions[0] < args.len() - 1,
                "switch must precede about:blank: {args:?}"
            );
        }
    }
}
