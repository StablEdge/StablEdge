//! 窗口 label 一组（静态 label + 动态前缀 + 判定函数），从 `constants.rs` 拆出；
//! 引用路径仍是 `crate::ipc::constants::windows`，codegen 不受影响。
//! 静态窗口 label 的真相源是 `tauri.conf.json` 的 `app.windows`，与前端 `WINDOW_LABEL.*` 一一对应。

/// 主窗口 label。
///
/// `tauri.conf.json` 的 `app.windows[0]` 已显式声明 `"label": "main"`（P2-1）。
pub const MAIN: &str = "main";

/// 编辑工作区浏览器标签的内嵌 WebView label 前缀。实际 label =
/// `format!("{}g{}-{}", BROWSER_TAB_PREFIX, generation, tab_id)`（`tab_id`
/// 为前端生成的 uuid，本身已是 kebab-safe）。这些 WebView 由 `commands::browser_tab`
/// 通过 `Window::add_child` 内嵌进主窗口，加载任意远端 URL。Tauri 仍会给它们注入
/// `__TAURI_INTERNALS__`，宿主命令由 `plugin::window::guard` 统一拒绝，WebMessage 由
/// `app_lifecycle::webview_ipc_lockdown` 关闭；页面与宿主之间只通过原生回调（伪 scheme /
/// eval）通信。Agent 浏览器复用同一前缀。
pub const BROWSER_TAB_PREFIX: &str = "browser-tab-";

/// agent 后台浏览器（macOS）隐藏窗口的 label 前缀。实际 label =
/// `format!("{}{}", AGENT_HIDDEN_PREFIX, tab_id)`。
///
/// 这些窗口由 `agent_browser::backend::webkit_hidden` 在 Host 侧直接创建，
/// 以 `visible(false)` 承载 agent 的后台浏览页面：前端不渲染、不感知，
/// sidecar 只见不透明的 `tab_id`。因此**不进** [`ALL`]（那是前端 / sidecar
/// 的 codegen 枚举源），避免把纯 Host 内部标识泄进跨进程契约。
#[cfg(target_os = "macos")]
pub const AGENT_HIDDEN_PREFIX: &str = "agent-hidden-";
/// 读 Cookie 用的 1×1 隐藏子 WebView label 前缀（`browser-cookie-g<gen>-<uuid>`），
/// 见 `agent_browser::cookies::webview`。同样会被注入 IPC，由 guard 全部拒绝。
///
/// 不进 [`ALL`]：只在宿主内部使用，加进去会改变 codegen 产物。
pub const BROWSER_COOKIE_PREFIX: &str = "browser-cookie-g";

/// 清理浏览器数据用的 1×1 隐藏子 WebView label 前缀（`browser-clear-g<gen>-<uuid>`），
/// 见 `commands::browser_data_clear`。同样会被注入 IPC，由 guard 全部拒绝。
///
/// 不进 [`ALL`]：只在宿主内部使用，加进去会改变 codegen 产物。
pub const BROWSER_CLEAR_PREFIX: &str = "browser-clear-g";

/// 运行期新建的工作区窗口 label 前缀（`workspace-<id>`），见
/// `commands::window_workspace`。与 `main` 同一前端入口、同一套外观。
pub const WORKSPACE_PREFIX: &str = "workspace-";

/// 插件独立窗口 label 前缀（`plugin-window-<ms>-<seq>`），见 `plugin::window`。
/// 加载宿主前端的壳页；**不算**工作区窗口，不进窗口的项目 / 对话登记，只能调白名单命令。
pub const PLUGIN_WINDOW_PREFIX: &str = "plugin-window-";

/// 插件网页窗口里的子 WebView label 前缀（`plugin-web-<ms>-<seq>`，与父窗口同序号），
/// 见 `plugin::window::web`。只加载远端 https 网页，任何命令都不放行。
pub const PLUGIN_WEB_PREFIX: &str = "plugin-web-";

/// 终端版专注的临时选择小窗 label 前缀（`focus-picker-<pick_id>`），见 `focus::pick_window`。
/// 加载应用前端，只渲染屏幕 / 窗口选择器与屏蔽裁切编辑器；只能调 guard 里本窗口的白名单命令。
///
/// 不进 [`ALL`]：加进去会改变 codegen 产物（含 sidecar 的 Python 常量）。前端同值常量在
/// `src/platform/focusPickWindow.ts`。
pub const FOCUS_PICKER_WINDOW_PREFIX: &str = "focus-picker-";

/// 输入框截图的框选窗口 label 前缀（`screenshot-overlay-<session>-<屏号>`），见 `screenshot`。
/// 每块显示器一个，加载应用前端；没有 capability，只能调 guard 里本窗口的白名单命令。
///
/// 不进 [`ALL`]：理由同 [`FOCUS_PICKER_WINDOW_PREFIX`]。前端同值常量在 `src/platform/screenshot.ts`。
pub const SCREENSHOT_OVERLAY_WINDOW_PREFIX: &str = "screenshot-overlay-";

/// codegen 枚举源。规则同 `events::ALL`。
pub const ALL: &[(&str, &str)] = &[
    ("MAIN", MAIN),
    ("BROWSER_TAB_PREFIX", BROWSER_TAB_PREFIX),
    ("WORKSPACE_PREFIX", WORKSPACE_PREFIX),
    ("PLUGIN_WINDOW_PREFIX", PLUGIN_WINDOW_PREFIX),
    ("PLUGIN_WEB_PREFIX", PLUGIN_WEB_PREFIX),
];

/// 是否为承载完整应用前端的工作区窗口（`main` 或运行期新建的工作区窗口）。
pub fn is_workspace_window(label: &str) -> bool {
    label == MAIN || label.starts_with(WORKSPACE_PREFIX)
}

/// 是否为插件独立窗口。
pub fn is_plugin_window(label: &str) -> bool {
    label.starts_with(PLUGIN_WINDOW_PREFIX)
}

/// 是否为终端版专注的选择小窗。
pub fn is_focus_picker_window(label: &str) -> bool {
    label.starts_with(FOCUS_PICKER_WINDOW_PREFIX)
}

/// 是否为输入框截图的框选窗口。
pub fn is_screenshot_overlay_window(label: &str) -> bool {
    label.starts_with(SCREENSHOT_OVERLAY_WINDOW_PREFIX)
}

/// 是否为插件网页窗口里的子 WebView。
pub fn is_plugin_web_view(label: &str) -> bool {
    label.starts_with(PLUGIN_WEB_PREFIX)
}

/// 是否为加载不可信内容的子 WebView：浏览器标签（含 Agent 浏览器）、读 Cookie /
/// 清理浏览器数据的隐藏 WebView。
///
/// 这些 WebView 经 `Window::add_child` 挂在主窗口下，Tauri 无条件注入
/// `__TAURI_INTERNALS__`；本项目没有 app ACL manifest，app 命令不经 ACL 直接进入
/// `invoke_handler`。它们本身不依赖 Tauri IPC，`plugin::window::guard` 据此一律拒绝，
/// `app_lifecycle::webview_ipc_lockdown` 也据此关掉 WebView2 的 WebMessage / HostObjects。
pub fn is_untrusted_child_webview(label: &str) -> bool {
    [
        BROWSER_TAB_PREFIX,
        BROWSER_COOKIE_PREFIX,
        BROWSER_CLEAR_PREFIX,
    ]
    .iter()
    .any(|prefix| label.starts_with(prefix))
}

/// 生成编辑工作区浏览器标签的内嵌 WebView 完整 label。
///
/// 真相源：与本文件 `BROWSER_TAB_PREFIX` 及前端
/// `src/components/editor/constants.ts::BROWSER_WEBVIEW_LABEL_PREFIX` 一致。
pub fn browser_tab_label(generation: u64, tab_id: &str) -> String {
    format!("{BROWSER_TAB_PREFIX}g{generation}-{tab_id}")
}

/// 生成 agent 后台浏览器隐藏窗口的完整 label（macOS）。
#[cfg(target_os = "macos")]
pub fn agent_hidden_label(tab_id: &str) -> String {
    format!("{}{}", AGENT_HIDDEN_PREFIX, tab_id)
}

#[cfg(test)]
mod capability_scope_tests {
    use super::*;

    /// 锁定 `capabilities/default.json` 只按 webview 白名单授权：`windows` 命中的窗口会把
    /// 插件权限漏给挂在下面的浏览器标签 / 插件网页子 WebView（P8）。插件窗口壳页另走
    /// `capabilities/plugin-window.json`（Q140），不再由 default 覆盖，见 `plugin::window::capability_tests`。
    const DEFAULT_CAPABILITY: &str = include_str!("../../../capabilities/default.json");
    const EXPECTED_WEBVIEWS: [&str; 2] = ["main", "workspace-*"];
    const GLOB_STAR: char = '*';

    fn matches(pattern: &str, label: &str) -> bool {
        match pattern.strip_suffix(GLOB_STAR) {
            Some(prefix) => label.starts_with(prefix),
            None => pattern == label,
        }
    }

    fn webviews() -> Vec<String> {
        let cap: serde_json::Value = serde_json::from_str(DEFAULT_CAPABILITY).expect("valid json");
        assert!(
            cap.get("windows").is_none(),
            "default.json must not use `windows`"
        );
        cap["webviews"]
            .as_array()
            .expect("webviews array")
            .iter()
            .map(|v| v.as_str().expect("string label").to_owned())
            .collect()
    }

    #[test]
    fn dynamic_window_labels_compose_correctly() {
        assert_eq!(browser_tab_label(7, "abc"), "browser-tab-g7-abc");
    }

    #[test]
    fn only_main_and_workspace_windows_host_the_app() {
        assert!(is_workspace_window("main"));
        assert!(is_workspace_window("workspace-1"));
        assert!(!is_workspace_window("browser-tab-g1-x"));
        assert!(!is_workspace_window("island"));
    }

    #[test]
    fn default_capability_targets_app_webviews_only() {
        assert_eq!(webviews(), EXPECTED_WEBVIEWS);
    }

    #[test]
    fn default_capability_covers_app_windows_but_not_child_webviews() {
        let patterns = webviews();
        let hit = |label: &str| patterns.iter().any(|p| matches(p, label));
        for label in [MAIN.to_owned(), format!("{WORKSPACE_PREFIX}1-1")] {
            assert!(hit(&label), "{label} must be granted");
        }
        for label in [
            format!("{PLUGIN_WINDOW_PREFIX}1-1"),
            browser_tab_label(1, "x"),
            browser_tab_label(1, "agent-t"),
            format!("{BROWSER_COOKIE_PREFIX}1-x"),
            format!("{BROWSER_CLEAR_PREFIX}1-x"),
            format!("{PLUGIN_WEB_PREFIX}1-1"),
        ] {
            assert!(!hit(&label), "{label} must not be granted");
        }
    }
}
