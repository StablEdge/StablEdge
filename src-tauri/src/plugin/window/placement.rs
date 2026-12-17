//! 新窗口摆位：优先上次位置（仍落在某块工作区内），否则按预设位置贴着发起窗口所在显示器。

#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager};

use super::bounds_store;
use super::builder::Placement;
use super::geometry::{self, Point, Size};
use super::monitors::{self, Display};
use super::spec::WindowSpec;
use crate::plugin::manifest::PluginWindowSize;
use crate::state::AppState;

fn physical(size: PluginWindowSize, scale: f64) -> Size {
    Size {
        width: geometry::scaled(f64::from(size.width), scale).max(1) as u32,
        height: geometry::scaled(f64::from(size.height), scale).max(1) as u32,
    }
}

/// 上次位置：仍落在某块工作区内才用，否则回退预设（拔掉外接显示器的情况）。
fn saved_placement(
    displays: &[Display],
    spec: &WindowSpec,
    saved: bounds_store::SavedBounds,
) -> Option<(Point, Size, f64)> {
    let logical = PluginWindowSize {
        width: saved.width.max(spec.min_size.width),
        height: saved.height.max(spec.min_size.height),
    };
    let origin = Point {
        x: saved.x,
        y: saved.y,
    };
    displays.iter().find_map(|display| {
        let size = geometry::fit_size(display.area, physical(logical, display.scale));
        geometry::area_for_saved(&[display.area], origin, size).map(|area| {
            (
                geometry::clamp_into(area, origin, size),
                size,
                display.scale,
            )
        })
    })
}

pub(super) fn resolve(
    app: &AppHandle,
    state: &AppState,
    plugin_id: &str,
    window_id: &str,
    spec: &WindowSpec,
    opener_label: &str,
    focus: bool,
) -> Placement {
    let displays = monitors::all(app);
    let remembered = spec
        .remember_bounds
        .then(|| bounds_store::load(&state.user_root(), plugin_id, window_id))
        .flatten()
        .and_then(|saved| saved_placement(&displays, spec, saved));
    if let Some((origin, size, scale)) = remembered {
        return Placement {
            origin,
            size,
            scale,
            focus,
        };
    }
    let opener = app.get_window(opener_label);
    let display = opener
        .as_ref()
        .map(|window| monitors::for_window(app, window))
        .unwrap_or_else(|| monitors::primary(app));
    let opener_origin = opener
        .and_then(|window| window.outer_position().ok())
        .map(|position| Point {
            x: position.x,
            y: position.y,
        });
    let size = geometry::fit_size(display.area, physical(spec.size, display.scale));
    let origin = geometry::preset_origin(
        spec.position,
        display.area,
        size,
        opener_origin,
        display.scale,
    );
    Placement {
        origin,
        size,
        scale: display.scale,
        focus,
    }
}
