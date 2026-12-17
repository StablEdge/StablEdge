//! 显示器查找：工作区、缩放、对插件公开的序号列表（只给序号与尺寸）。

#[cfg(feature = "gui")]
use tauri::{AppHandle, Monitor, Window};

use super::geometry::Rect;
use super::types::PluginWindowDisplay;

/// 找不到任何显示器时的兜底工作区（与岛窗口一致）。
const FALLBACK_AREA: Rect = Rect {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
};
const FALLBACK_SCALE: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Display {
    pub area: Rect,
    pub scale: f64,
    pub primary: bool,
}

pub(super) const FALLBACK_DISPLAY: Display = Display {
    area: FALLBACK_AREA,
    scale: FALLBACK_SCALE,
    primary: true,
};

fn area_of(monitor: &Monitor) -> Rect {
    let area = monitor.work_area();
    Rect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    }
}

fn display_of(monitor: &Monitor, primary: Option<&Monitor>) -> Display {
    Display {
        area: area_of(monitor),
        scale: monitor.scale_factor(),
        primary: primary.is_some_and(|value| value.position() == monitor.position()),
    }
}

/// 全部显示器，按左上角排序，保证序号在一次运行内稳定。
pub(super) fn all(app: &AppHandle) -> Vec<Display> {
    let primary = app.primary_monitor().ok().flatten();
    let mut displays: Vec<Display> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| display_of(monitor, primary.as_ref()))
        .collect();
    displays.sort_by_key(|display| (display.area.x, display.area.y));
    displays
}

pub(super) fn primary(app: &AppHandle) -> Display {
    let displays = all(app);
    displays
        .iter()
        .copied()
        .find(|display| display.primary)
        .or_else(|| displays.first().copied())
        .unwrap_or(FALLBACK_DISPLAY)
}

/// 窗口当前所在显示器；取不到时退回主显示器。
pub(super) fn for_window(app: &AppHandle, window: &Window) -> Display {
    let primary_monitor = app.primary_monitor().ok().flatten();
    window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| display_of(&monitor, primary_monitor.as_ref()))
        .unwrap_or_else(|| primary(app))
}

/// 对插件公开的显示器列表：序号 + 工作区逻辑尺寸。
pub(super) fn public_list(app: &AppHandle) -> Vec<PluginWindowDisplay> {
    all(app)
        .iter()
        .enumerate()
        .map(|(index, display)| PluginWindowDisplay {
            index: index as u32,
            width: (f64::from(display.area.width) / display.scale).round() as u32,
            height: (f64::from(display.area.height) / display.scale).round() as u32,
            primary: display.primary,
        })
        .collect()
}
