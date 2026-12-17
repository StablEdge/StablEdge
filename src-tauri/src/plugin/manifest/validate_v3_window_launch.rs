//! `contributions.windows[].launch` 的安装校验。与 `plugin/protocol/v3/manifest.schema.json`
//! 和 `scripts/plugin-manifest-window-launch.mjs` 三处一致。
//!
//! - 同一个 workspace 至多一个 `launch: "window"` 的窗口：入口与窗口一一对应，运行时不用猜；
//! - `launch: "window"` 必须 `single_instance: true`：再点入口只聚焦已有窗口；
//! - 同一个 workspace 不能既有 `launch: "window"` 又有 `launch: "panel"`：一个要主窗口、
//!   一个要面板，两个声明互相矛盾，宿主不替作者选。`panel` 不要求单实例，可以有多个。

use std::collections::HashSet;

use super::surface_types::{PluginWindowContribution, PluginWindowLaunch};
use super::validate_v3_surfaces::{invalid, SurfaceResult};

pub(super) const LAUNCH_DUPLICATE_FIELD: &str =
    "contributions.windows[].launch (only one window per workspace may launch)";
pub(super) const LAUNCH_SINGLE_INSTANCE_FIELD: &str =
    "contributions.windows[].launch (requires single_instance)";
pub(super) const LAUNCH_WINDOW_PANEL_CONFLICT_FIELD: &str =
    "contributions.windows[].launch (window and panel cannot share a workspace)";

pub(super) fn validate_window_launch(windows: &[PluginWindowContribution]) -> SurfaceResult {
    let mut launched_workspaces = HashSet::new();
    let mut panel_workspaces = HashSet::new();
    for window in windows {
        match window.launch {
            PluginWindowLaunch::Workspace => {}
            PluginWindowLaunch::Panel => {
                panel_workspaces.insert(window.workspace.as_str());
            }
            PluginWindowLaunch::Window => {
                if !window.single_instance {
                    return invalid(LAUNCH_SINGLE_INSTANCE_FIELD);
                }
                if !launched_workspaces.insert(window.workspace.as_str()) {
                    return invalid(LAUNCH_DUPLICATE_FIELD);
                }
            }
        }
    }
    if !launched_workspaces.is_disjoint(&panel_workspaces) {
        return invalid(LAUNCH_WINDOW_PANEL_CONFLICT_FIELD);
    }
    Ok(())
}
