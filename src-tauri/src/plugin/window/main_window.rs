//! workspace 的「主窗口」判定（Rust 版）。
//!
//! 规则与前端唯一实现 `src/entities/knowledge-plugin/windowLaunch.ts` 的
//! `launchWindowIdFromManifest` 逐条一致（用户 11-14 定，设计见
//! `docs/mode/插件窗口能力方案.md` 第 13 节），按 workspace 判定：
//! 1. 有窗口写了 `launch: "window"` → 它是主窗口；
//! 2. 否则有窗口写了 `launch: "panel"` → 保留面板，没有主窗口；
//! 3. 否则清单顺序第一个「单实例且没有 `content`」的窗口是主窗口；
//! 4. 都不满足 → 普通面板。
//!
//! 宿主需要自己判定，是因为常驻与随启动在登录后由宿主执行，那时没有前端可问。
//! 两边用例表互相对应：本模块 `main_window_tests.rs` ↔
//! `src/features/plugin-workspace/pluginLaunchWindow.test.ts`。改规则时两边一起改。

use crate::plugin::manifest::{PluginWindowContribution, PluginWindowLaunch};
use crate::plugin::registry::PluginRecord;

/// 一个有主窗口的 workspace。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MainWindow {
    pub workspace_id: String,
    pub window_id: String,
}

/// 第 3 条的候选：单实例（再点入口只聚焦），且加载的是 workspace 自己的页面而不是网页。
fn is_implicit_main_window(window: &PluginWindowContribution) -> bool {
    window.single_instance && window.content.is_none()
}

/// 锚定 `workspace_id` 的主窗口 id；该 workspace 渲染面板（或没有窗口）时返回 `None`。
pub(crate) fn main_window_id<'a>(
    windows: &'a [PluginWindowContribution],
    workspace_id: &str,
) -> Option<&'a str> {
    let anchored: Vec<&'a PluginWindowContribution> = windows
        .iter()
        .filter(|window| window.workspace == workspace_id)
        .collect();
    if let Some(explicit) = anchored
        .iter()
        .copied()
        .find(|window| window.launch == PluginWindowLaunch::Window)
    {
        return Some(explicit.id.as_str());
    }
    if anchored
        .iter()
        .any(|window| window.launch == PluginWindowLaunch::Panel)
    {
        return None;
    }
    anchored
        .iter()
        .copied()
        .find(|window| is_implicit_main_window(window))
        .map(|window| window.id.as_str())
}

/// 插件全部有主窗口的 workspace，按 workspace 在 `windows[]` 里首次出现的顺序。
pub(crate) fn main_windows(windows: &[PluginWindowContribution]) -> Vec<MainWindow> {
    let mut seen: Vec<&str> = Vec::new();
    let mut out = Vec::new();
    for window in windows {
        let workspace_id = window.workspace.as_str();
        if seen.contains(&workspace_id) {
            continue;
        }
        seen.push(workspace_id);
        if let Some(window_id) = main_window_id(windows, workspace_id) {
            out.push(MainWindow {
                workspace_id: workspace_id.to_string(),
                window_id: window_id.to_string(),
            });
        }
    }
    out
}

/// 插件全部主窗口 id。
pub(crate) fn main_window_ids(windows: &[PluginWindowContribution]) -> Vec<String> {
    main_windows(windows)
        .into_iter()
        .map(|main| main.window_id)
        .collect()
}

/// 外置窗口插件：至少一个 workspace 有主窗口（前端 `launchWindowWorkspaceIds` 非空）。
pub(crate) fn has_main_window(windows: &[PluginWindowContribution]) -> bool {
    !main_windows(windows).is_empty()
}

/// `window` 是不是它锚定 workspace 的主窗口。
pub(crate) fn is_main_window(
    windows: &[PluginWindowContribution],
    window: &PluginWindowContribution,
) -> bool {
    main_window_id(windows, &window.workspace) == Some(window.id.as_str())
}

/// 注册表记录里声明的窗口；旧包没有 `contributions` 时为空。
pub(crate) fn record_windows(record: &PluginRecord) -> &[PluginWindowContribution] {
    record
        .manifest
        .contributions
        .as_ref()
        .map(|contributions| contributions.windows.as_slice())
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "main_window_tests.rs"]
mod tests;
