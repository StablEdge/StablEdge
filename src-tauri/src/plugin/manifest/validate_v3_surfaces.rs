//! manifest v3 出现位置（windows / pages / profile_items / editors）的安装校验。
//! 网页窗口见 `validate_v3_window_web`，编辑器与写回权限见 `validate_v3_editor_surfaces`。
//!
//! 全部错误沿用 `ManifestError::InvalidField`（→ `PLUGIN_MANIFEST_INVALID`），字段名
//! 精确到出错的数组与属性，作者能直接定位到写错的那一项。

use std::collections::HashSet;

use super::super::registry_permissions::{
    is_window_permission, PERMISSION_EDITOR_WRITE_DOCUMENT, PERMISSION_UI_WINDOW,
    PERMISSION_UI_WINDOW_ALWAYS_ON_TOP, PERMISSION_UI_WINDOW_HIDE_TASKBAR,
    PERMISSION_UI_WINDOW_TRANSPARENT,
};
use super::limits;
use super::path_rules::valid_local_id;
use super::surface_types::{
    PluginPageContribution, PluginProfileItemContribution, PluginSurfaceKind, PluginWindowChrome,
    PluginWindowContent, PluginWindowContribution, PluginWindowSize,
};
use super::{validate_v3_window_launch, validate_v3_window_web};
use super::{ManifestError, PluginContributions, PluginManifest};

pub(super) type SurfaceResult = Result<(), ManifestError>;

pub(super) fn invalid(field: &'static str) -> SurfaceResult {
    Err(ManifestError::InvalidField(field))
}

pub(super) fn valid_text(value: &str, max_chars: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max_chars
}

/// 出现位置带来的权限（`ui.window*` 与 `editor.write_document`），供 `validate_v3` 的权限白名单使用。
pub(super) fn is_surface_permission(permission: &str) -> bool {
    is_window_permission(permission) || permission == PERMISSION_EDITOR_WRITE_DOCUMENT
}

/// 校验一组 id 合法且互不重复。
pub(super) fn unique_ids<'a>(ids: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = HashSet::new();
    ids.into_iter()
        .all(|id| valid_local_id(id) && seen.insert(id))
}

impl PluginManifest {
    pub(super) fn validate_v3_surfaces(
        &self,
        contributions: &PluginContributions,
    ) -> SurfaceResult {
        let workspace_ids: HashSet<&str> = contributions
            .workspaces
            .iter()
            .map(|workspace| workspace.id.as_str())
            .collect();
        let resource_ids: HashSet<&str> = contributions
            .resources
            .iter()
            .map(|resource| resource.id.as_str())
            .collect();
        self.validate_window_permissions(contributions)?;
        validate_windows(&contributions.windows, &workspace_ids, |permission| {
            self.has_capability(permission)
        })?;
        validate_v3_window_launch::validate_window_launch(&contributions.windows)?;
        validate_v3_window_web::validate_web_permissions(
            &contributions.windows,
            &|permission: &str| self.has_capability(permission),
        )?;
        validate_pages(&contributions.pages, &workspace_ids, &resource_ids)?;
        validate_profile_items(contributions, &workspace_ids, &resource_ids)?;
        self.validate_v3_editors(contributions, &workspace_ids)
    }

    /// `ui.window` 与 `windows[]` 必须成对出现；敏感子权限没有窗口可用时同样是死配置。
    fn validate_window_permissions(&self, contributions: &PluginContributions) -> SurfaceResult {
        let has_windows = !contributions.windows.is_empty();
        if has_windows && !self.has_capability(PERMISSION_UI_WINDOW) {
            return invalid("contributions.windows (requires ui.window)");
        }
        let requests_window_permission = self
            .requested_permissions
            .iter()
            .any(|request| is_window_permission(&request.permission));
        if !has_windows && requests_window_permission {
            return invalid("requested_permissions (ui.window.* requires contributions.windows)");
        }
        // `open_on_startup` 与 `ui.window.autostart` 不再成对校验（0.4.5 取消）：两者各自独立接受。
        Ok(())
    }
}

fn min_dimension(chrome: PluginWindowChrome) -> u32 {
    if chrome.is_frameless() {
        limits::MIN_FRAMELESS_WINDOW_DIMENSION
    } else {
        limits::MIN_FRAMED_WINDOW_DIMENSION
    }
}

fn size_in_bounds(size: PluginWindowSize, floor: u32) -> bool {
    (floor..=limits::MAX_WINDOW_DIMENSION).contains(&size.width)
        && (floor..=limits::MAX_WINDOW_DIMENSION).contains(&size.height)
}

fn not_larger(small: PluginWindowSize, large: PluginWindowSize) -> bool {
    small.width <= large.width && small.height <= large.height
}

/// `min_size ≤ size ≤ max_size`（声明了才比较）。
fn within_declared_range(window: &PluginWindowContribution, size: PluginWindowSize) -> bool {
    window.min_size.is_none_or(|min| not_larger(min, size))
        && window.max_size.is_none_or(|max| not_larger(size, max))
}

fn validate_windows(
    windows: &[PluginWindowContribution],
    workspace_ids: &HashSet<&str>,
    has_permission: impl Fn(&str) -> bool,
) -> SurfaceResult {
    if windows.len() > limits::MAX_WINDOWS {
        return invalid("contributions.windows (too many)");
    }
    if !unique_ids(windows.iter().map(|window| window.id.as_str())) {
        return invalid("contributions.windows[].id");
    }
    for window in windows {
        if !valid_text(&window.title, limits::MAX_WINDOW_TITLE_CHARS) {
            return invalid("contributions.windows[].title");
        }
        let content = window.content();
        if !workspace_ids.contains(content.anchor_workspace()) {
            return invalid("contributions.windows[].workspace");
        }
        if let PluginWindowContent::Web { web, .. } = content {
            validate_v3_window_web::validate_web_window(window, web, &has_permission)?;
        }
        if window.transparent && !window.chrome.is_frameless() {
            return invalid("contributions.windows[].transparent (requires chrome none)");
        }
        if window.transparent && !has_permission(PERMISSION_UI_WINDOW_TRANSPARENT) {
            return invalid("contributions.windows[].transparent (requires ui.window.transparent)");
        }
        if window.always_on_top && !has_permission(PERMISSION_UI_WINDOW_ALWAYS_ON_TOP) {
            return invalid(
                "contributions.windows[].always_on_top (requires ui.window.always_on_top)",
            );
        }
        if !window.taskbar && !has_permission(PERMISSION_UI_WINDOW_HIDE_TASKBAR) {
            return invalid("contributions.windows[].taskbar (requires ui.window.hide_taskbar)");
        }
        validate_window_geometry(window)?;
    }
    Ok(())
}

fn validate_window_geometry(window: &PluginWindowContribution) -> SurfaceResult {
    let floor = min_dimension(window.chrome);
    let declared = [Some(window.size), window.min_size, window.max_size];
    if declared
        .iter()
        .flatten()
        .any(|size| !size_in_bounds(*size, floor))
    {
        return invalid("contributions.windows[].size (out of bounds)");
    }
    if !within_declared_range(window, window.size)
        || window
            .min_size
            .zip(window.max_size)
            .is_some_and(|(min, max)| !not_larger(min, max))
    {
        return invalid("contributions.windows[].size (min_size <= size <= max_size)");
    }
    if window.layouts.len() > limits::MAX_WINDOW_LAYOUTS
        || !unique_ids(window.layouts.iter().map(|layout| layout.id.as_str()))
    {
        return invalid("contributions.windows[].layouts");
    }
    if window.layouts.iter().any(|layout| {
        !size_in_bounds(layout.size, floor) || !within_declared_range(window, layout.size)
    }) {
        return invalid("contributions.windows[].layouts[].size");
    }
    Ok(())
}

fn validate_pages(
    pages: &[PluginPageContribution],
    workspace_ids: &HashSet<&str>,
    resource_ids: &HashSet<&str>,
) -> SurfaceResult {
    if pages.len() > limits::MAX_PAGES {
        return invalid("contributions.pages (too many)");
    }
    if !unique_ids(pages.iter().map(|page| page.id.as_str())) {
        return invalid("contributions.pages[].id");
    }
    for page in pages {
        if !valid_text(&page.title, limits::MAX_PAGE_TITLE_CHARS) {
            return invalid("contributions.pages[].title");
        }
        if !workspace_ids.contains(page.workspace.as_str()) {
            return invalid("contributions.pages[].workspace");
        }
        if page
            .icon
            .as_deref()
            .is_some_and(|icon| !resource_ids.contains(icon))
        {
            return invalid("contributions.pages[].icon");
        }
    }
    Ok(())
}

fn validate_profile_items(
    contributions: &PluginContributions,
    workspace_ids: &HashSet<&str>,
    resource_ids: &HashSet<&str>,
) -> SurfaceResult {
    let items: &[PluginProfileItemContribution] = &contributions.profile_items;
    if items.len() > limits::MAX_PROFILE_ITEMS {
        return invalid("contributions.profile_items (too many)");
    }
    if !unique_ids(items.iter().map(|item| item.id.as_str())) {
        return invalid("contributions.profile_items[].id");
    }
    let window_ids: HashSet<&str> = contributions
        .windows
        .iter()
        .map(|window| window.id.as_str())
        .collect();
    let page_ids: HashSet<&str> = contributions
        .pages
        .iter()
        .map(|page| page.id.as_str())
        .collect();
    for item in items {
        if !valid_text(&item.label, limits::MAX_PROFILE_LABEL_CHARS) {
            return invalid("contributions.profile_items[].label");
        }
        if item
            .icon
            .as_deref()
            .is_some_and(|icon| !resource_ids.contains(icon))
        {
            return invalid("contributions.profile_items[].icon");
        }
        if item.menu.len() > limits::MAX_PROFILE_MENU_ITEMS
            || !unique_ids(item.menu.iter().map(|entry| entry.id.as_str()))
            || item
                .menu
                .iter()
                .any(|entry| !valid_text(&entry.label, limits::MAX_PROFILE_LABEL_CHARS))
        {
            return invalid("contributions.profile_items[].menu");
        }
        for entry in &item.menu {
            let targets = match entry.opens.kind {
                PluginSurfaceKind::Workspace => workspace_ids,
                PluginSurfaceKind::Window => &window_ids,
                PluginSurfaceKind::Page => &page_ids,
            };
            if !targets.contains(entry.opens.id.as_str()) {
                return invalid("contributions.profile_items[].menu[].opens");
            }
        }
    }
    Ok(())
}
