//! 网页窗口（L2 `web_allowlist`）：父窗口 `plugin-window-*` 不加载应用前端，只挂一个
//! 独立子 WebView `plugin-web-*` 打开 https 网页（方案 §3.1、§9「L 实现结果」）。
//!
//! 安全边界：
//! - 子 WebView 没有 bridge、没有壳页；label 前缀 `plugin-web-` 在 `guard` 里拒绝全部命令；
//! - 存储按账号 + 插件隔离（Windows 独立数据目录；macOS 14+ 按标识的持久 store，更旧的 mac 与其他平台非持久存储）；
//! - 只放行 https，白名单外 / 私网 / 其他协议的主框架、子框架导航一律拦截并在标题提示；
//! - 下载先拦截再由宿主对话框确认后交给系统浏览器；弹窗全部拒绝（白名单内改为本窗口打开）；
//! - 证书错误硬失败、网页权限请求默认拒绝、DevTools 与自动填充关闭（`platform_win`）；
//! - 窗口标题只由宿主写入：`插件名 · 注册域（完整主机）`。建窗时按起始地址合成，之后在每次
//!   导航提交与完成时按当前地址重写（不在导航提交前写，见 `notice::on_page_started`）。

#[cfg(feature = "gui")]
mod builder;
#[cfg(feature = "gui")]
mod notice;
#[cfg(feature = "gui")]
pub(super) mod open;
// macOS 持久登录 + 加固（保护清单 §88）。
#[cfg(all(target_os = "macos", feature = "gui"))]
pub(crate) mod platform_macos;
#[cfg(all(windows, feature = "gui"))]
mod platform_win;
pub(crate) mod policy;
pub(crate) mod title_i18n;
#[cfg(all(test, feature = "gui"))]
mod title_tests;

#[cfg(feature = "gui")]
use serde::Serialize;

#[cfg(feature = "gui")]
use crate::ipc::constants::windows::{PLUGIN_WEB_PREFIX, PLUGIN_WINDOW_PREFIX};
use crate::plugin::manifest::PluginWindowWebKind;

/// 网页窗口在登记表里的标记（导航范围由子 WebView 的回调闭包持有，不另存）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WebWindowState {
    pub kind: PluginWindowWebKind,
}

/// 父窗口 `plugin-window-<序号>` 对应的子 WebView label `plugin-web-<序号>`。
#[cfg(feature = "gui")]
pub(crate) fn webview_label(parent_label: &str) -> String {
    let suffix = parent_label
        .strip_prefix(PLUGIN_WINDOW_PREFIX)
        .unwrap_or(parent_label);
    format!("{PLUGIN_WEB_PREFIX}{suffix}")
}

#[cfg(all(test, feature = "gui"))]
mod tests {
    use super::*;
    use crate::ipc::constants::windows::{is_plugin_web_view, is_plugin_window};

    #[test]
    fn webview_label_is_not_a_plugin_window_label() {
        let label = webview_label("plugin-window-1700000000000-3");
        assert_eq!(label, "plugin-web-1700000000000-3");
        assert!(is_plugin_web_view(&label));
        assert!(!is_plugin_window(&label));
    }
}

/// 宿主事件 `plugin_window_web_navigated` 的 payload：网页窗口导航完成或被拦截。
///
/// 只给主机与注册域，不给路径与查询（可能含令牌）。供宿主域名条（C2 合并后接入）使用。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct PluginWindowWebNavigatedPayload {
    pub handle: String,
    pub plugin_id: String,
    pub window_id: String,
    /// 完整主机（带非默认端口，IDN 为 punycode 原样）。
    pub host: String,
    /// 注册域（eTLD+1）；IP 地址为其字面量。
    pub registrable_domain: String,
    /// 被拦截时为 `PLUGIN_WINDOW_WEB_NAVIGATION_BLOCKED`，此时 host / 注册域是被拦截的目标。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub blocked_code: Option<String>,
}
