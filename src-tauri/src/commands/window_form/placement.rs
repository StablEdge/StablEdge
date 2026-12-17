//! 岛窗口的摆放：锚点换算、按布局定尺寸与位置。
//!
//! 纯几何在 `geometry.rs`，这里只做「拿窗口 + 宿主状态 → 调 tauri 窗口 API」的胶水，
//! 单独成文件是为了让 `mod.rs` 只留形态 / 布局命令与状态。

use super::geometry::{default_anchor, island_size, place_hint, place_in_area, Area};
use super::{
    hint_side, layout, set_hint_side, size, step_err, HintSide, IslandLayout, PhysicalPoint,
};
use crate::commands::error::CommandResult;
use tauri::{Monitor, PhysicalPosition, PhysicalSize, Position, Size, Window};

/// 找不到显示器时的兜底工作区（与历史行为一致）。
const FALLBACK_AREA: Area = (PhysicalPosition::new(0, 0), PhysicalSize::new(1920, 1080));

/// 显示器工作区（任务栏之外的可用区域）。
fn work_area(monitor: &Monitor) -> Area {
    let area = monitor.work_area();
    (area.position, area.size)
}

/// 找锚点所在显示器；找不到就退回窗口当前显示器 / 主显示器。
fn monitor_for(window: &Window, anchor: Option<PhysicalPoint>) -> Option<Monitor> {
    if let Some(p) = anchor {
        // 用锚点左上一点点，避免正好落在显示器边界外。
        if let Ok(Some(m)) = window.monitor_from_point(f64::from(p.x) - 1.0, f64::from(p.y) - 1.0) {
            return Some(m);
        }
    }
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
}

/// 当前锚点：由窗口实际位置 + 尺寸算出（拖拽后前端据此持久化）。
///
/// hint 布局的右侧摆法里小球贴窗口**左下**，窗口右下角不是锚点，要单独换算回小球右下角。
pub(super) fn read_anchor(window: &Window) -> Option<PhysicalPoint> {
    let pos = window.outer_position().ok()?;
    let window_size = window.outer_size().ok()?;
    if layout() == IslandLayout::Hint && hint_side() == HintSide::Right {
        let scale = window.scale_factor().ok()?;
        let orb = island_size(size(), IslandLayout::Orb, scale).width as i32;
        return Some(PhysicalPoint {
            x: pos.x + orb,
            y: pos.y + window_size.height as i32,
        });
    }
    Some(PhysicalPoint {
        x: pos.x + window_size.width as i32,
        y: pos.y + window_size.height as i32,
    })
}

/// 按锚点与布局摆放岛窗口；hint 布局顺带记下提示条摆在哪一侧。
pub(super) fn apply_island_geometry(
    op: &'static str,
    window: &Window,
    layout: IslandLayout,
    anchor: Option<PhysicalPoint>,
) -> CommandResult<()> {
    let scale = window
        .scale_factor()
        .map_err(|e| step_err(op, "scale_factor", e))?;
    let target = island_size(size(), layout, scale);
    let area = monitor_for(window, anchor)
        .as_ref()
        .map(work_area)
        .unwrap_or(FALLBACK_AREA);
    let anchor = anchor.unwrap_or_else(|| default_anchor(area, scale));
    let position = if layout == IslandLayout::Hint {
        let orb = island_size(size(), IslandLayout::Orb, scale);
        let (position, side) = place_hint(area, anchor, target, orb);
        set_hint_side(side);
        position
    } else {
        set_hint_side(HintSide::Left);
        place_in_area(area, anchor, target).0
    };
    window
        .set_size(Size::Physical(target))
        .map_err(|e| step_err(op, "set_size", e))?;
    window
        .set_position(Position::Physical(position))
        .map_err(|e| step_err(op, "set_position", e))?;
    Ok(())
}
