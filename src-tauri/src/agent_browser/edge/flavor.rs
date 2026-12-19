//! 这个后端在当前平台上驱动的是哪一种 Chromium 系浏览器。
//!
//! Windows 上是系统自带的 Edge，Linux 上是用户自己装的 Google Chrome，没有时用 Chromium（按
//! `chrome_locate` 的候选表找，两者在这里不分）。它们的调试协议、管道用法、资料目录用法
//! 都一样，差别只有这里列的几项。其余代码一律从 [`CURRENT`]（或 [`BROWSER`]）取值，
//! 不自己判断平台。

use super::antibot::AntibotTracker;
use super::process::EdgeMode;
use crate::agent_browser::backend::BackendKind;
use std::path::{Path, PathBuf};

/// 让 Chromium 把自身日志写到 stderr（落在 profile 目录里的日志文件），启动失败时才有线索可查。
pub(super) const LOGGING_SWITCH: &str = "--enable-logging=stderr";
/// 日志级别：只要 INFO 及以上，不开 VLOG。
pub(super) const LOG_VERBOSITY_SWITCH: &str = "--v=0";

/// 禁止 Chromium M138+ 的「以管理员启动就降权重启」：重启出的进程经 explorer 拉起，拿不到 fd 3/4。
/// 只有 Windows 上有这回事。
pub(super) const NO_DE_ELEVATE_SWITCH: &str = "--do-not-de-elevate";

/// Linux 上不让 Chrome 去找系统钥匙串存密码和 Cookie 的加密钥。不带它，没有默认钥匙串、
/// 或钥匙串锁着的机器会弹出系统的设密码或解锁框，把第一次开网页卡到超时。
/// 带了以后加密钥不进钥匙串，资料目录里的 Cookie 靠目录权限保护（见
/// `agent_browser::profile::ensure_private_dir`）。存法必须固定：同一个资料目录这次带、下次不带，
/// 旧 Cookie 可能读不出来。
pub(super) const BASIC_PASSWORD_STORE_SWITCH: &str = "--password-store=basic";

/// Linux 上 Chrome 放崩溃上报文件的目录由这个环境变量指定。不设时 Chrome 每次启动都会写
/// `~/.config/google-chrome/Crash Reports/settings.dat`，和 `--user-data-dir` 指到哪无关，等于动了
/// 用户自己那份 Chrome 的目录；设了以后就写到变量指的目录里（Ubuntu 24.04、Fedora 44 上的
/// Chrome 158 实测，11-23、11-25）。找 Chrome 时跑的 `--version` 不写这个文件。Chromium 是同一套代码，
/// 默认写 `~/.config/chromium/Crash Reports`，同样由这个变量改地方（待笔记本实测确认）。
const BREAKPAD_DUMP_LOCATION: &str = "BREAKPAD_DUMP_LOCATION";
/// 资料目录里放崩溃上报文件的子目录，和 Chrome 默认目录里的同名。
const CRASH_REPORTS_DIR: &str = "Crash Reports";

/// 一种浏览器与另一种的全部差别。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Flavor {
    /// 报错里给人看的名字。
    pub name: &'static str,
    /// 设置页「浏览引擎」一行按它显示是哪种浏览器。
    pub kind: BackendKind,
    /// 紧跟在管道开关后面的参数：不带它，管道就可能交不到真正干活的那个进程手里。
    pub pipe_guard_args: &'static [&'static str],
    /// 只有这种浏览器才有的功能，用这些参数关掉。
    pub vendor_args: &'static [&'static str],
    /// 这种浏览器所在的系统才需要的参数。
    pub platform_args: &'static [&'static str],
    /// 被反爬拦住后能不能换成「屏外真实窗口」重开。做不到的只计数、不升级。
    pub offscreen_window: bool,
    /// 无头模式命中反爬验证页时，接在提示后面告诉 Agent 接下来怎么办。
    pub headless_blocked_hint: &'static str,
    /// 让浏览器把自己的日志写进 stderr 的参数，紧跟在窗口尺寸后面。
    pub stderr_log_args: &'static [&'static str],
    /// 启动时用这个环境变量把崩溃上报目录指到资料目录里；`None` 是不用设。
    pub crash_dir_env: Option<&'static str>,
}

pub(super) const EDGE: Flavor = Flavor {
    name: "Edge",
    kind: BackendKind::EdgeCdp,
    pipe_guard_args: &[NO_DE_ELEVATE_SWITCH],
    // 关掉 Edge 自带的侧栏、应用中心、购物助手：它们会自己开面板、发请求。
    vendor_args: &["--disable-features=msEdgeSidebarV2,msHubApps,msEdgeShoppingAssist"],
    platform_args: &[],
    offscreen_window: true,
    headless_blocked_hint: "若再次命中，Host 会自动切换为真实窗口模式重试。",
    stderr_log_args: &[LOGGING_SWITCH, LOG_VERBOSITY_SWITCH],
    crash_dir_env: None,
};

pub(super) const CHROME: Flavor = Flavor {
    // 用的是候选表里哪一个，启动时才知道（见 `chrome_locate`），报错里两个都写上。
    name: "Google Chrome / Chromium",
    kind: BackendKind::ChromeCdp,
    pipe_guard_args: &[],
    vendor_args: &[],
    // 不找系统钥匙串，原因见 [`BASIC_PASSWORD_STORE_SWITCH`]。
    platform_args: &[BASIC_PASSWORD_STORE_SWITCH],
    // Linux 首版不做：Wayland 下应用定不了自己窗口的位置，「屏外」窗口会直接出现在
    // 用户桌面上，也没有 Windows 那种按进程把窗口藏起来的办法。
    offscreen_window: false,
    headless_blocked_hint: "若再次命中，请改用 fetch_page / 其它来源，或向用户说明。",
    // Linux 上保持原样不加：Chrome 在 Linux 上 ERROR 及以上默认就写 stderr（未实测）；专用 Chrome
    // 长期运行，开了 INFO 级日志，资料目录里的日志文件会一直涨。以后要开只改这一行。
    stderr_log_args: &[],
    // 不往用户自己那份 Chrome 的目录里写，原因见 [`BREAKPAD_DUMP_LOCATION`]。
    crash_dir_env: Some(BREAKPAD_DUMP_LOCATION),
};

/// 当前平台用的那一种。
pub(super) const CURRENT: Flavor = if cfg!(target_os = "linux") {
    CHROME
} else {
    EDGE
};
/// [`CURRENT`] 的名字，单独导出是为了能直接写进 `format!("{BROWSER} …")`。
pub(super) const BROWSER: &str = CURRENT.name;

/// 给当前浏览器建反爬簿记：开不了屏外窗口的，簿记就不做升级。
pub(super) fn antibot_tracker() -> AntibotTracker {
    tracker_for(&CURRENT)
}

fn tracker_for(flavor: &Flavor) -> AntibotTracker {
    if flavor.offscreen_window {
        AntibotTracker::default()
    } else {
        AntibotTracker::headless_only()
    }
}

/// 启动当前浏览器时要额外设的环境变量。只在宿主的环境上增补，别的照传。
pub(super) fn launch_env(profile_dir: &Path) -> Vec<(&'static str, PathBuf)> {
    env_for(&CURRENT, profile_dir)
}

fn env_for(flavor: &Flavor, profile_dir: &Path) -> Vec<(&'static str, PathBuf)> {
    flavor
        .crash_dir_env
        .map(|name| (name, profile_dir.join(CRASH_REPORTS_DIR)))
        .into_iter()
        .collect()
}

/// 命中拦截页但还没升级时给 agent 的提示（按当前进程模式区分下一步）。
pub(super) fn blocked_notice(host: &str, hits: u32, mode: EdgeMode) -> String {
    notice_for(&CURRENT, host, hits, mode)
}

fn notice_for(flavor: &Flavor, host: &str, hits: u32, mode: EdgeMode) -> String {
    match mode {
        EdgeMode::Headless => format!(
            "{host} 返回了反爬验证页（第 {hits} 次）。可等待几秒后用 text 重读；{}",
            flavor.headless_blocked_hint
        ),
        // 专用 Chrome（`Visible`）不经这套反爬计数；万一走到，话和真实窗口的一样。
        EdgeMode::WindowedOffscreen | EdgeMode::Visible => format!(
            "{host} 在真实窗口模式下仍返回反爬验证页（第 {hits} 次）。该站点可能需要人工完成验证，\
             请改用 fetch_page / 其它来源，或向用户说明。"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::super::antibot::{Verdict, ESCALATE_AFTER};
    use super::*;

    const THREAD: &str = "t1";
    const HOST: &str = "a.com";
    /// 只有开得了屏外窗口的浏览器，提示里才能许诺这件事。
    const WINDOW_PROMISE: &str = "真实窗口";

    #[test]
    fn edge_escalates_to_an_offscreen_window_after_the_threshold() {
        let mut tracker = tracker_for(&EDGE);
        for _ in 1..ESCALATE_AFTER {
            tracker.observe(THREAD, HOST, EdgeMode::Headless, true);
        }
        let hits = ESCALATE_AFTER;
        let verdict = tracker.observe(THREAD, HOST, EdgeMode::Headless, true);
        assert_eq!(verdict, Verdict::Escalate { hits });
        let preferred = tracker.preferred_mode(Some(HOST));
        assert_eq!(preferred, EdgeMode::WindowedOffscreen);
    }

    #[test]
    fn chrome_only_counts_hits_and_never_asks_for_a_window() {
        let mut tracker = tracker_for(&CHROME);
        for hits in 1..=ESCALATE_AFTER + 1 {
            assert_eq!(
                tracker.observe(THREAD, HOST, EdgeMode::Headless, true),
                Verdict::Blocked { hits }
            );
        }
        assert!(!tracker.is_sticky(HOST));
        assert_eq!(tracker.preferred_mode(Some(HOST)), EdgeMode::Headless);
    }

    /// 拆到这里之前 Edge 的原话，一个字不能变。
    #[test]
    fn the_edge_headless_notice_is_unchanged() {
        assert_eq!(
            notice_for(&EDGE, HOST, 2, EdgeMode::Headless),
            "a.com 返回了反爬验证页（第 2 次）。可等待几秒后用 text 重读；\
             若再次命中，Host 会自动切换为真实窗口模式重试。"
        );
    }

    #[test]
    fn the_hint_only_promises_a_window_where_one_can_be_opened() {
        assert!(notice_for(&EDGE, HOST, 1, EdgeMode::Headless).contains(WINDOW_PROMISE));
        let chrome = notice_for(&CHROME, HOST, 1, EdgeMode::Headless);
        assert!(!chrome.contains(WINDOW_PROMISE));
        assert!(chrome.contains("fetch_page"));
    }

    /// 设置页按这两个字符串选文案（`src/platform/agentBrowser.ts`），改名要两边一起改。
    #[test]
    fn each_browser_reports_its_own_kind_under_a_fixed_wire_name() {
        let wire = |kind: BackendKind| serde_json::to_string(&kind).expect("serialize");
        assert_eq!(wire(EDGE.kind), "\"edge_cdp\"");
        assert_eq!(wire(CHROME.kind), "\"chrome_cdp\"");
    }

    #[test]
    fn only_edge_needs_the_no_de_elevate_guard() {
        assert_eq!(EDGE.pipe_guard_args, [NO_DE_ELEVATE_SWITCH]);
        assert!(CHROME.pipe_guard_args.is_empty());
    }

    /// Chrome 恰好设一个变量，把崩溃上报目录指到资料目录里；Edge 什么都不设。
    /// 变量名和目录名写成字面量：改了它们，实测结论就不作数了。
    #[test]
    fn only_chrome_moves_its_crash_reports_into_the_profile() {
        let profile = Path::new("profile");
        assert_eq!(
            env_for(&CHROME, profile),
            [("BREAKPAD_DUMP_LOCATION", profile.join("Crash Reports"))]
        );
        assert!(env_for(&EDGE, profile).is_empty());
    }
}
