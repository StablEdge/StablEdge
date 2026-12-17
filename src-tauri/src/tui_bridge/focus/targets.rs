//! 目标的核对与开盯：客户端给的目标先对照宿主现有的终端、显示器、窗口核实一遍，再起宿主盯梢。

use std::collections::HashSet;
use std::sync::Arc;

use super::body;
use super::entry::{WatchEntry, WatchKind};
use super::keys;
use super::limits::{clip_chars, MAX_TERMINAL_LABEL_CHARS};
use super::lost::SavedWindow;
#[cfg(feature = "focus-screen")]
use super::masks;
use super::params::TargetSpec;
use super::self_pids::SelfExclusion;
#[cfg(feature = "focus-screen")]
use crate::focus::capture;
use crate::focus::capture::{DisplayInfo, FocusTarget, WindowInfo};
use crate::focus::region::FocusRegions;
use crate::focus::terminal_watch::{self, TerminalTriggerRules};
use crate::focus::watch::{self, WatchOwner};
use crate::terminal::TerminalStatus;
use crate::tui_bridge::protocol::{codes, BridgeError};
use crate::tui_bridge::text::localized;

/// 终端默认触发规则，照抄 `src/features/focus/focusTerminals.ts` 的 `DEFAULT_TERMINAL_RULES`。
const DEFAULT_KEYWORDS: &[&str] = &[
    "error",
    "failed",
    "Traceback",
    "Exception",
    "panic",
    "denied",
];
const DEFAULT_EXIT_CODE: bool = true;
/// 终端版不换壁纸：用户没在终端版里设这一项，图形版也默认关。
#[cfg(feature = "focus-screen")]
const SOLID_WALLPAPER: bool = false;
/// key 的前缀（同 picker 的 `display:<index>` / `window:<hwnd>`）。
const KEY_TERMINAL: &str = "terminal";
const KEY_DISPLAY: &str = "display";
const KEY_WINDOW: &str = "window";

/// 核实过、还没开盯的一个目标。
#[derive(Debug, Clone)]
pub(super) struct Resolved {
    pub key: String,
    pub kind: WatchKind,
    pub label: String,
    pub target: Option<FocusTarget>,
    pub shell_id: Option<String>,
    pub regions: FocusRegions,
    pub saved_window: Option<SavedWindow>,
}

pub(super) fn default_rules() -> TerminalTriggerRules {
    TerminalTriggerRules {
        keywords: DEFAULT_KEYWORDS.iter().map(|k| (*k).to_owned()).collect(),
        exit_code: DEFAULT_EXIT_CODE,
        ignore: Vec::new(),
    }
}

pub(super) fn key_of(target: &FocusTarget) -> String {
    match target {
        FocusTarget::Display { index } => format!("{KEY_DISPLAY}:{index}"),
        FocusTarget::Window { hwnd } => format!("{KEY_WINDOW}:{hwnd}"),
        FocusTarget::Portal { id } => format!("portal:{id}"),
    }
}

fn unavailable(key: &str) -> BridgeError {
    localized(codes::FOCUS_TARGET_UNAVAILABLE, key, &[])
}

/// 当前的显示器与窗口（阻塞枚举放到阻塞线程）。
#[cfg(feature = "focus-screen")]
async fn visual_inventory() -> Result<(Vec<DisplayInfo>, Vec<WindowInfo>), BridgeError> {
    tokio::task::spawn_blocking(|| {
        let displays = capture::list_displays()?;
        Ok::<_, String>((displays, capture::list_windows()))
    })
    .await
    .ok()
    .and_then(Result::ok)
    .ok_or_else(|| unavailable(keys::LIST_FAILED))
}

/// 没开 `focus-screen`：带屏幕或窗口目标的请求在这里整批拒掉（`TUI_BRIDGE_UNSUPPORTED`）。
#[cfg(not(feature = "focus-screen"))]
async fn visual_inventory() -> Result<(Vec<DisplayInfo>, Vec<WindowInfo>), BridgeError> {
    Err(super::screen_unsupported())
}

/// 一个视觉目标对照当前清单核实（纯函数）：显示器要在、窗口要在且不是终端版自己的
/// （句柄或所属进程命中 [`SelfExclusion`]）。
pub(super) fn resolve_visual(
    target: FocusTarget,
    label: Option<String>,
    regions: FocusRegions,
    displays: &[DisplayInfo],
    windows: &[WindowInfo],
    exclusion: &SelfExclusion,
) -> Result<Resolved, BridgeError> {
    let key = key_of(&target);
    let (kind, default_label, saved_window) = match target {
        FocusTarget::Display { index } => {
            if !displays.iter().any(|d| d.index == index) {
                return Err(unavailable(keys::DISPLAY_GONE));
            }
            (WatchKind::Display, body::display_label(index), None)
        }
        FocusTarget::Window { hwnd } => {
            let window = windows
                .iter()
                .find(|w| w.hwnd == hwnd)
                .ok_or_else(|| unavailable(keys::WINDOW_GONE))?;
            if exclusion.excludes(window) {
                return Err(unavailable(keys::OWN_WINDOW));
            }
            let saved = SavedWindow {
                hwnd,
                process_name: window.process_name.clone(),
                title: window.title.clone(),
            };
            let name = body::window_label(&window.process_name, &window.title);
            (WatchKind::Window, name, Some(saved))
        }
        // 终端版还没有系统弹框选法（`hello.focus` 报 `system_dialog_only`），不会发来这种目标。
        FocusTarget::Portal { .. } => {
            return Err(unavailable(keys::LIST_FAILED));
        }
    };
    Ok(Resolved {
        key,
        kind,
        label: clip_chars(&label.unwrap_or(default_label), MAX_TERMINAL_LABEL_CHARS),
        target: Some(target),
        shell_id: None,
        regions,
        saved_window,
    })
}

/// 核实一批目标；同一个 key 只留第一个。任何一个不行整批失败（什么都不开）。
pub(super) async fn resolve_all(
    specs: Vec<TargetSpec>,
    exclusion: &SelfExclusion,
) -> Result<Vec<Resolved>, BridgeError> {
    let needs_visual = specs
        .iter()
        .any(|spec| matches!(spec, TargetSpec::Visual { .. }));
    let (displays, windows) = if needs_visual {
        visual_inventory().await?
    } else {
        (Vec::new(), Vec::new())
    };
    let needs_terminals = specs
        .iter()
        .any(|spec| matches!(spec, TargetSpec::Terminal { .. }));
    let terminals = if needs_terminals {
        crate::host::app_state().terminal.list().await
    } else {
        Vec::new()
    };
    let mut seen = HashSet::new();
    let mut resolved = Vec::new();
    for spec in specs {
        let item = match spec {
            TargetSpec::Terminal { shell_id } => {
                let info = terminals
                    .iter()
                    .find(|t| t.shell_id == shell_id && t.status == TerminalStatus::Running)
                    .ok_or_else(|| unavailable(keys::TERMINAL_GONE))?;
                Resolved {
                    key: format!("{KEY_TERMINAL}:{shell_id}"),
                    kind: WatchKind::Terminal,
                    label: clip_chars(&body::terminal_label(info), MAX_TERMINAL_LABEL_CHARS),
                    target: None,
                    shell_id: Some(shell_id),
                    regions: FocusRegions::default(),
                    saved_window: None,
                }
            }
            TargetSpec::Visual {
                target,
                label,
                regions,
            } => resolve_visual(target, label, regions, &displays, &windows, exclusion)?,
        };
        if seen.insert(item.key.clone()) {
            resolved.push(item);
        }
    }
    Ok(resolved)
}

/// 起宿主盯梢，返回宿主盯梢 id。盯显示器时每帧遮掉终端版自己的窗口。
/// 没开 `focus-screen` 时只有终端盯梢；视觉目标在 [`resolve_all`] 就被拒了，走不到这里。
pub(super) fn start_host_watch(
    kind: WatchKind,
    target: Option<&FocusTarget>,
    shell_id: Option<&str>,
    regions: &FocusRegions,
    exclusion: &Arc<SelfExclusion>,
) -> Option<String> {
    match (kind, target, shell_id) {
        (WatchKind::Terminal, _, Some(shell_id)) => Some(terminal_watch::start_as(
            crate::host::app_state().terminal.clone(),
            shell_id.to_owned(),
            default_rules(),
            WatchOwner::Runner,
        )),
        #[cfg(feature = "focus-screen")]
        (_, Some(target), _) => {
            let extra = match target {
                FocusTarget::Display { index } => masks::provider(*index, exclusion.clone()),
                FocusTarget::Window { .. } | FocusTarget::Portal { .. } => None,
            };
            Some(watch::start_with(
                target.clone(),
                regions.clone(),
                SOLID_WALLPAPER,
                WatchOwner::Runner,
                extra,
            ))
        }
        _ => {
            #[cfg(not(feature = "focus-screen"))]
            let _ = (regions, exclusion);
            None
        }
    }
}

/// 核实过的目标开盯，变成会话里的一项（`watch_id` 由调用方从会话里取）。
pub(super) fn start_entry(
    watch_id: String,
    item: Resolved,
    exclusion: &Arc<SelfExclusion>,
) -> WatchEntry {
    let host_watch_id = start_host_watch(
        item.kind,
        item.target.as_ref(),
        item.shell_id.as_deref(),
        &item.regions,
        exclusion,
    );
    WatchEntry {
        watch_id,
        host_watch_id,
        key: item.key,
        kind: item.kind,
        label: item.label,
        target: item.target,
        shell_id: item.shell_id,
        regions: item.regions,
        lost: None,
        saved_window: item.saved_window,
        last_trigger: None,
    }
}

/// 叫停一批宿主盯梢（已经停了的忽略）。
pub(super) fn stop_host_watches(host_ids: &[String]) {
    for id in host_ids {
        watch::stop(id);
    }
}

#[cfg(test)]
#[path = "targets_tests.rs"]
mod tests;
