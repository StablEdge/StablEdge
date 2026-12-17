//! 判断当前控制台是不是「老式控制台」（Win10 自带的 conhost 窗口等），决定要不要走兼容显示
//! （`theme::RenderProfile`）。判定写成纯函数 [`classify`]，输入是各项探测结果；
//! 真正的探测只在 Windows 上做（`win_probe`），其他平台探测结果全空，判为正常。
//!
//! 判为老式的条件：没有 `WT_SESSION`、也没有 `TERM_PROGRAM` 这类现代终端标记，并且满足任一条：
//! - 打不开 `ENABLE_VIRTUAL_TERMINAL_PROCESSING`；
//! - Windows build 号低于 [`MODERN_CONSOLE_MIN_BUILD`]；
//! - 控制台窗口是 conhost 自己画的那种（窗口类 `ConsoleWindowClass` 且可见）。
//!
//! `STABLEDGE_TUI_RENDER=legacy|modern` 可以强制指定，优先于一切探测。

/// 强制指定渲染模式的环境变量。
pub const RENDER_ENV: &str = "STABLEDGE_TUI_RENDER";
const FORCE_LEGACY: &str = "legacy";
const FORCE_MODERN: &str = "modern";
/// Windows Terminal 给每个会话设的环境变量。
pub(super) const WT_SESSION_ENV: &str = "WT_SESSION";
/// VS Code、WezTerm、mintty 等现代终端会设 `TERM_PROGRAM`。
const TERM_PROGRAM_ENV: &str = "TERM_PROGRAM";

/// 低于这个 build 号、又没有现代终端标记的，一律按老式控制台处理。取 Windows 11 首版（21H2）
/// 的 22000。依据：
/// - 0.4.6 用户报告的乱码出在 Win10 自带 conhost 上，那时虚拟终端（VT）已经打开、颜色正常，
///   说明「能开 VT」不足以说明能正确画宽字符，Win10 这一代 conhost 整体都不可靠；
/// - Win10 上除了 Windows Terminal（自带 OpenConsole，有 `WT_SESSION`）和设了 `TERM_PROGRAM`
///   的终端，其余 ConPTY 终端背后用的都是系统那份 conhost，宽字符问题一样；
/// - Win11 的 conhost 窗口仍会被下面的窗口类检测抓到，所以阈值只需要挡住 Win10 及更早。
pub const MODERN_CONSOLE_MIN_BUILD: u32 = 22000;

/// 输出代码页是这些时，conhost 把东亚「歧义宽度」字符（· ● … 希腊字母等）画成两格：
/// 日 932、简中 936、韩 949、繁中 950；UTF-8（65001）下取决于字体，按保守算也画成两格。
/// 拿不到代码页时同样按两格算。
const WIDE_AMBIGUOUS_CODEPAGES: [u32; 5] = [932, 936, 949, 950, 65001];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsoleKind {
    /// Windows Terminal、macOS / Linux 图形终端等：差量重绘可靠。
    Modern,
    /// 老式控制台：每帧整屏重画、不播动效、ASCII 线框、保守宽度。
    Legacy,
}

/// 各项探测结果。`None` 表示没探测到（非 Windows，或拿不到控制台）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Probe {
    /// `STABLEDGE_TUI_RENDER` 指定的模式。
    pub forced: Option<ConsoleKind>,
    /// 有 `WT_SESSION`。
    pub wt_session: bool,
    /// 有非空的 `TERM_PROGRAM`。
    pub modern_program: bool,
    /// 能不能打开 `ENABLE_VIRTUAL_TERMINAL_PROCESSING`。
    pub vt: Option<bool>,
    /// Windows build 号。
    pub build: Option<u32>,
    /// 控制台窗口是 conhost 自己画的可见窗口（不是 ConPTY 背后的隐藏窗口）。
    pub conhost_window: bool,
}

/// 探测得到的控制台信息。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Console {
    pub kind: ConsoleKind,
    /// 歧义宽度字符会不会被画成两格（只在老式控制台下有意义）。
    pub wide_ambiguous: bool,
}

impl Console {
    pub fn is_legacy(self) -> bool {
        self.kind == ConsoleKind::Legacy
    }
}

/// 判定（纯函数）：强制指定 > 现代终端标记 > 老式特征。
pub fn classify(probe: &Probe) -> ConsoleKind {
    if let Some(kind) = probe.forced {
        return kind;
    }
    if probe.wt_session || probe.modern_program {
        return ConsoleKind::Modern;
    }
    let old_build = probe.build.is_some_and(|b| b < MODERN_CONSOLE_MIN_BUILD);
    if probe.vt == Some(false) || old_build || probe.conhost_window {
        ConsoleKind::Legacy
    } else {
        ConsoleKind::Modern
    }
}

/// `STABLEDGE_TUI_RENDER` 的值 → 强制的模式；空或认不出的值不强制。
pub fn parse_forced(value: Option<&str>) -> Option<ConsoleKind> {
    let value = value?.trim();
    if value.eq_ignore_ascii_case(FORCE_LEGACY) {
        Some(ConsoleKind::Legacy)
    } else if value.eq_ignore_ascii_case(FORCE_MODERN) {
        Some(ConsoleKind::Modern)
    } else {
        None
    }
}

/// 这个输出代码页下歧义宽度字符会不会画成两格；不知道代码页时按会。
pub fn wide_ambiguous(codepage: Option<u32>) -> bool {
    codepage.is_none_or(|cp| WIDE_AMBIGUOUS_CODEPAGES.contains(&cp))
}

/// 读环境变量得到的那几项（纯函数，便于单测）。
fn env_probe(var: impl Fn(&str) -> Option<String>) -> Probe {
    Probe {
        forced: parse_forced(var(RENDER_ENV).as_deref()),
        wt_session: var(WT_SESSION_ENV).is_some(),
        modern_program: var(TERM_PROGRAM_ENV).is_some_and(|v| !v.trim().is_empty()),
        ..Probe::default()
    }
}

/// 探测当前控制台。Windows 上会顺手打开 VT（crossterm 进全屏时本来也要开）。
pub fn detect() -> Console {
    let env = env_probe(|key| std::env::var(key).ok());
    let probe = Probe {
        forced: env.forced,
        wt_session: env.wt_session,
        modern_program: env.modern_program,
        ..platform_probe()
    };
    Console {
        kind: classify(&probe),
        wide_ambiguous: wide_ambiguous(platform_codepage()),
    }
}

#[cfg(windows)]
fn platform_probe() -> Probe {
    use super::win_probe;
    Probe {
        vt: win_probe::enable_vt(),
        build: win_probe::build_number(),
        conhost_window: win_probe::conhost_window(),
        ..Probe::default()
    }
}

/// 非 Windows：没有老式控制台，探测结果全空（判为正常，除非用环境变量强制）。
#[cfg(not(windows))]
fn platform_probe() -> Probe {
    Probe::default()
}

#[cfg(windows)]
fn platform_codepage() -> Option<u32> {
    super::win_probe::output_codepage()
}

#[cfg(not(windows))]
fn platform_codepage() -> Option<u32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIN10_BUILD: u32 = 19045;
    const WIN11_BUILD: u32 = 22631;

    fn win11() -> Probe {
        Probe {
            vt: Some(true),
            build: Some(WIN11_BUILD),
            ..Probe::default()
        }
    }

    #[test]
    fn win11_without_conhost_window_is_modern() {
        assert_eq!(classify(&win11()), ConsoleKind::Modern);
        // 非 Windows：什么都没探测到。
        assert_eq!(classify(&Probe::default()), ConsoleKind::Modern);
    }

    #[test]
    fn each_legacy_signal_alone_is_enough() {
        let no_vt = Probe {
            vt: Some(false),
            ..win11()
        };
        let old = Probe {
            build: Some(WIN10_BUILD),
            ..win11()
        };
        let conhost = Probe {
            conhost_window: true,
            ..win11()
        };
        for probe in [no_vt, old, conhost] {
            assert_eq!(classify(&probe), ConsoleKind::Legacy, "{probe:?}");
        }
        // 阈值本身算现代。
        let edge = Probe {
            build: Some(MODERN_CONSOLE_MIN_BUILD),
            ..win11()
        };
        assert_eq!(classify(&edge), ConsoleKind::Modern);
    }

    #[test]
    fn modern_terminal_markers_win_over_legacy_signals() {
        let worst = Probe {
            vt: Some(false),
            build: Some(WIN10_BUILD),
            conhost_window: true,
            ..Probe::default()
        };
        assert_eq!(classify(&worst), ConsoleKind::Legacy);
        let wt = Probe {
            wt_session: true,
            ..worst
        };
        let vscode = Probe {
            modern_program: true,
            ..worst
        };
        assert_eq!(classify(&wt), ConsoleKind::Modern);
        assert_eq!(classify(&vscode), ConsoleKind::Modern);
    }

    #[test]
    fn forced_mode_wins_over_everything() {
        let wt = Probe {
            wt_session: true,
            forced: Some(ConsoleKind::Legacy),
            ..win11()
        };
        assert_eq!(classify(&wt), ConsoleKind::Legacy);
        let conhost = Probe {
            conhost_window: true,
            vt: Some(false),
            forced: Some(ConsoleKind::Modern),
            ..Probe::default()
        };
        assert_eq!(classify(&conhost), ConsoleKind::Modern);
    }

    #[test]
    fn parses_render_env() {
        assert_eq!(parse_forced(Some("legacy")), Some(ConsoleKind::Legacy));
        assert_eq!(parse_forced(Some(" Modern ")), Some(ConsoleKind::Modern));
        assert_eq!(parse_forced(Some("auto")), None);
        assert_eq!(parse_forced(Some("")), None);
        assert_eq!(parse_forced(None), None);
    }

    #[test]
    fn reads_environment_markers() {
        let probe = env_probe(|key| match key {
            RENDER_ENV => Some("legacy".to_owned()),
            WT_SESSION_ENV => Some("abc".to_owned()),
            TERM_PROGRAM_ENV => Some("  ".to_owned()),
            _ => None,
        });
        assert_eq!(probe.forced, Some(ConsoleKind::Legacy));
        assert!(probe.wt_session);
        // 空白的 TERM_PROGRAM 不算现代终端标记。
        assert!(!probe.modern_program);
        let vscode = env_probe(|key| (key == TERM_PROGRAM_ENV).then(|| "vscode".to_owned()));
        assert!(vscode.modern_program && vscode.forced.is_none());
    }

    #[test]
    fn ambiguous_width_follows_codepage() {
        assert!(wide_ambiguous(Some(936)));
        assert!(wide_ambiguous(Some(65001)));
        assert!(wide_ambiguous(None));
        // 俄文 866、西欧 437 / 1252 下歧义宽度字符只占一格。
        assert!(!wide_ambiguous(Some(866)));
        assert!(!wide_ambiguous(Some(437)));
        assert!(!wide_ambiguous(Some(1252)));
    }
}
