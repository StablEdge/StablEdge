//! 已打开窗口上的操作：关闭、聚焦、标题、布局、自定坐标、显示器、列表。

#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager, Window};

use super::geometry::{self, Point, Size as PxSize};
use super::monitors;
use super::native_move::move_window;
use super::ops::granted;
use super::position::{self, MoveDecision};
use super::types::{
    PluginWindowCloseReason, PluginWindowDisplay, PluginWindowInfo, PluginWindowLayoutResult,
    PluginWindowPositionRequest, PluginWindowTargetRequest,
};
use super::{codes, spec, WindowEntry};
use crate::commands::error::SerializableError;
use crate::ipc::constants::windows::{is_plugin_window, is_workspace_window};
use crate::plugin::registry_permissions::PERMISSION_UI_WINDOW_POSITION;
use crate::state::AppState;

fn native(app: &AppHandle, entry: &WindowEntry) -> Result<Window, SerializableError> {
    app.get_window(&entry.label).ok_or_else(codes::not_found)
}

/// 调用方自己的插件窗口（set_title / set_layout / set_position / displays 只能改自己）。
///
/// 网页窗口没有壳页，正常不会走到这里（子 WebView 被 guard 全拒）；兜底拒绝，
/// 保证网页窗口标题只由宿主写。
fn own(caller_label: &str) -> Result<WindowEntry, SerializableError> {
    if !is_plugin_window(caller_label) {
        return Err(codes::permission_denied("caller is not a plugin window"));
    }
    let entry = super::get(caller_label).ok_or_else(codes::not_found)?;
    if entry.web.is_some() {
        return Err(codes::web_unsupported(
            "window.set_title / set_layout / set_position",
        ));
    }
    Ok(entry)
}

/// close / focus 的目标：插件窗口只能动本插件的窗口；工作区窗口可代插件或宿主列表操作。
fn target(
    state: &AppState,
    caller_label: &str,
    request: &PluginWindowTargetRequest,
) -> Result<(WindowEntry, bool), SerializableError> {
    if is_plugin_window(caller_label) {
        let caller = super::get(caller_label).ok_or_else(codes::not_found)?;
        let Some(handle) = request.window_handle.as_deref() else {
            return Ok((caller, true));
        };
        let entry = super::find_by_handle(handle).ok_or_else(codes::not_found)?;
        if entry.plugin_id != caller.plugin_id {
            return Err(codes::not_found());
        }
        return Ok((entry, true));
    }
    if !is_workspace_window(caller_label) {
        return Err(codes::permission_denied("caller"));
    }
    let handle = request
        .window_handle
        .as_deref()
        .ok_or_else(codes::not_found)?;
    let entry = super::find_by_handle(handle).ok_or_else(codes::not_found)?;
    let Some(instance_id) = request.instance_id.as_deref() else {
        // 宿主自己的「插件窗口」列表。
        return Ok((entry, false));
    };
    let owner = state
        .plugin_workspace
        .session_plugin_id(instance_id)
        .map_err(|_| codes::permission_denied("surface session"))?;
    if owner != entry.plugin_id {
        return Err(codes::not_found());
    }
    Ok((entry, true))
}

pub(crate) fn close(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginWindowTargetRequest,
) -> Result<(), SerializableError> {
    let (entry, by_plugin) = target(state, caller_label, &request)?;
    let reason = if by_plugin {
        PluginWindowCloseReason::Plugin
    } else {
        PluginWindowCloseReason::User
    };
    super::update(&entry.label, |item| {
        item.closing.get_or_insert(reason);
    });
    native(app, &entry)?
        .destroy()
        .map_err(|error| codes::open_failed("close", error))
}

pub(crate) fn focus(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginWindowTargetRequest,
) -> Result<(), SerializableError> {
    let (entry, by_plugin) = target(state, caller_label, &request)?;
    // 防抢焦点：插件发起的聚焦必须有用户激活。
    if by_plugin && request.user_activated != Some(true) {
        return Err(codes::activation_required());
    }
    crate::commands::window_workspace::reveal(&native(app, &entry)?);
    Ok(())
}

pub(crate) fn set_title(
    app: &AppHandle,
    caller_label: &str,
    tail: &str,
) -> Result<String, SerializableError> {
    let entry = own(caller_label)?;
    let title = spec::compose_title(&entry.spec.plugin_name, tail);
    native(app, &entry)?
        .set_title(&title)
        .map_err(|error| codes::open_failed("set_title", error))?;
    super::update(caller_label, |item| item.spec.title = title.clone());
    Ok(title)
}

fn current_rect(window: &Window) -> Result<(Point, PxSize), SerializableError> {
    let origin = window
        .outer_position()
        .map_err(|error| codes::open_failed("position", error))?;
    let size = window
        .outer_size()
        .map_err(|error| codes::open_failed("size", error))?;
    Ok((
        Point {
            x: origin.x,
            y: origin.y,
        },
        PxSize {
            width: size.width,
            height: size.height,
        },
    ))
}

pub(crate) fn set_layout(
    app: &AppHandle,
    caller_label: &str,
    layout_id: &str,
) -> Result<PluginWindowLayoutResult, SerializableError> {
    let entry = own(caller_label)?;
    let layout = entry
        .spec
        .layouts
        .iter()
        .find(|layout| layout.id == layout_id)
        .cloned()
        .ok_or_else(codes::layout_not_declared)?;
    let window = native(app, &entry)?;
    let display = monitors::for_window(app, &window);
    let (origin, old) = current_rect(&window)?;
    let new = geometry::fit_size(
        display.area,
        PxSize {
            width: geometry::scaled(f64::from(layout.size.width), display.scale) as u32,
            height: geometry::scaled(f64::from(layout.size.height), display.scale) as u32,
        },
    );
    let next = geometry::relayout(layout.anchor, display.area, origin, old, new);
    move_window(&window, next, Some(new))?;
    super::update(caller_label, |item| {
        item.layout_id = Some(layout.id.clone())
    });
    Ok(PluginWindowLayoutResult { size: layout.size })
}

/// `ui.window.position` 每次都实时核对：用户撤销后立即拒绝。
fn require_position_grant(state: &AppState, entry: &WindowEntry) -> Result<(), SerializableError> {
    if granted(
        state,
        &entry.plugin_id,
        &entry.workspace_id,
        PERMISSION_UI_WINDOW_POSITION,
    ) {
        Ok(())
    } else {
        Err(codes::permission_denied(PERMISSION_UI_WINDOW_POSITION))
    }
}

pub(crate) fn set_position(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginWindowPositionRequest,
) -> Result<(), SerializableError> {
    let entry = own(caller_label)?;
    require_position_grant(state, &entry)?;
    let displays = monitors::all(app);
    let display = usize::try_from(request.display)
        .ok()
        .and_then(|index| displays.get(index).copied())
        .ok_or_else(codes::display_not_found)?;
    match position::check_and_record(caller_label, request.user_activated == Some(true)) {
        MoveDecision::Allowed => {}
        MoveDecision::RateLimited => return Err(codes::rate_limited()),
        MoveDecision::ActivationRequired => return Err(codes::activation_required()),
    }
    let window = native(app, &entry)?;
    let (_, size) = current_rect(&window)?;
    let offset = Point {
        x: geometry::scaled(f64::from(request.x), display.scale),
        y: geometry::scaled(f64::from(request.y), display.scale),
    };
    let size = geometry::fit_size(display.area, size);
    let origin = geometry::offset_in_area(display.area, offset, size);
    move_window(&window, origin, None)
}

pub(crate) fn displays(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
) -> Result<Vec<PluginWindowDisplay>, SerializableError> {
    let entry = own(caller_label)?;
    require_position_grant(state, &entry)?;
    Ok(monitors::public_list(app))
}

/// 宿主「插件窗口」列表（主窗口 / 托盘入口）；插件窗口自己不能列。
pub(crate) fn list(caller_label: &str) -> Result<Vec<PluginWindowInfo>, SerializableError> {
    if !is_workspace_window(caller_label) {
        return Err(codes::permission_denied("caller"));
    }
    let mut items: Vec<PluginWindowInfo> = super::snapshot()
        .into_iter()
        .filter(|entry| entry.closing.is_none())
        .map(|entry| PluginWindowInfo {
            window_handle: entry.handle,
            plugin_id: entry.plugin_id,
            window_id: entry.window_id,
            title: entry.spec.title,
            taskbar: entry.spec.taskbar,
            always_on_top: entry.spec.always_on_top,
        })
        .collect();
    items.sort_by(|a, b| a.title.cmp(&b.title));
    Ok(items)
}
