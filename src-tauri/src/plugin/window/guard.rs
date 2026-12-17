//! 插件窗口的 invoke 守卫（方案 §6「IPC 白名单」）。
//!
//! 壳窗口加载应用前端，插件命令权限只有 `capabilities/plugin-window.json`（`webviews`
//! 只点名 `plugin-window-*`，无 `core:default`，事件经 `listen_bridge`）；`default.json` 的 `webviews`
//! 白名单只剩 `main` / `workspace-*`。浏览器标签、隐藏 WebView、插件网页子 WebView 两份白名单都不在，
//! 插件命令由 Tauri ACL 直接拒绝。app 命令不经 ACL：`lib.rs` 把命令分发闭包（`command_registry::handler()`）
//! 包一层，调用方 label 以 `plugin-window-` 开头时只放行本表命令，其余一律拒绝。
//!
//! 网页窗口的子 WebView（`plugin-web-*`）加载的是远端网页，tauri 仍会注入
//! `__TAURI_INTERNALS__`：这里对它一律拒绝，一条命令也不放。
//!
//! 主窗口下的浏览器子 WebView（`browser-tab-*`，含 Agent 浏览器；读 Cookie 的
//! `browser-cookie-g*`；清理浏览器数据的 `browser-clear-g*`）同样加载任意网页，
//! Tauri 也会注入 IPC。本项目没有 app ACL manifest，app 命令不经 ACL 直接进入
//! `invoke_handler`，本守卫是唯一拦截点：对这三类同样一律拒绝。它们与宿主只经
//! 伪 scheme + 原生回调 / eval 通信，不依赖 Tauri IPC。
//!
//! `SURFACE_ONLY_COMMANDS`（Q324）是反过来的正向白名单：这些命令只能由用户在应用界面
//! （`main` / `workspace-*`）上主动触发，其余任何 label（插件窗口、网页子 WebView、
//! 以及以后新增的 island、托盘等）一律拒绝，不必等新 label 被单独登记成不可信。
//!
//! 终端版专注的选择小窗（`focus-picker-*`，`focus::pick_window`）同样加载应用前端，
//! 只放行 `FOCUS_PICKER_WINDOW_COMMANDS`：列目标、取预览、本次选择的握手 / 提交 / 取消，
//! 以及主题 / 语言 / 偏好只读与日志。没有 capability，关窗与标题都经宿主命令完成。
//!
//! 输入框截图的框选窗口（`screenshot-overlay-*`）同理，规则在 [`screenshot`]：框选窗口只放行自己的
//! 白名单，`screenshot_overlay_*` 也只给框选窗口调。

#[cfg(feature = "gui")]
use tauri::ipc::Invoke;
#[cfg(feature = "gui")]
use tauri::Wry;

use crate::commands::error::SerializableError;
use crate::ipc::constants::windows::{
    is_focus_picker_window, is_plugin_web_view, is_plugin_window, is_untrusted_child_webview, MAIN,
    WORKSPACE_PREFIX,
};

/// 拒绝白名单外命令时返回的错误码（宿主 IPC 层，不进 bridge registry）。
pub(crate) const COMMAND_DENIED_CODE: &str = "PLUGIN_WINDOW_COMMAND_DENIED";

/// 插件窗口壳页可调用的全部命令。
pub(crate) const PLUGIN_WINDOW_SHELL_COMMANDS: &[&str] = &[
    // 插件窗口自身
    "plugin_window_open",
    "plugin_window_close",
    "plugin_window_focus",
    "plugin_window_set_title",
    "plugin_window_set_layout",
    "plugin_window_bootstrap",
    // 只显示调用方自己的窗口（壳页就绪后），宿主按调用方 label 定位
    "plugin_window_reveal",
    "plugin_window_set_position",
    "plugin_window_displays",
    // W4 窗口间通信（宿主按调用方 label 裁定插件）
    "plugin_surface_post_message",
    // Q140：插件窗口没有 core:event:allow-listen，只能按白名单订阅宿主事件（`listen_bridge`）
    "plugin_window_listen",
    "plugin_window_unlisten",
    // Q459 窗口中继：`agent.lite.*` / `agent.trigger` / `account.*` 经宿主转主窗口代发
    "plugin_window_relay_invoke",
    // 0.4.6 插件包裹拖到主窗口：宿主读系统光标（轮询）、取消 / 转退路（信号）；按调用方 label 与会话核
    "plugin_chip_drag_poll",
    "plugin_chip_drag_signal",
    // 现有 workspace bridge（iframe 内插件经壳页转发）
    "plugin_workspace_open",
    "plugin_workspace_close",
    "plugin_workspace_publish_context",
    "plugin_workspace_kv_get",
    "plugin_workspace_kv_set",
    "plugin_workspace_kv_delete",
    "plugin_workspace_storage_usage",
    "plugin_workspace_blob_begin",
    "plugin_workspace_blob_chunk",
    "plugin_workspace_blob_commit",
    "plugin_workspace_blob_abort",
    "plugin_workspace_blob_delete",
    "plugin_workspace_blob_list",
    "plugin_workspace_blob_resolve",
    "plugin_workspace_open_external",
    "plugin_workspace_capture_attachment",
    "plugin_workspace_agent_trigger_audit",
    "plugin_workspace_drop_ingest",
    "plugin_workspace_export_blob",
    "plugin_workspace_open_file",
    "plugin_worker_invoke",
    "plugin_worker_status",
    "plugin_worker_cancel",
    // 壳页在 `bridge.ready` 应答后补发本窗口插件的 Worker 状态（#10b）；按壳页会话的 instance 取
    "plugin_worker_lifecycle_replay",
    "plugin_host_service_invoke",
    "plugin_ai_runtime_invoke",
    "plugin_i18n_messages",
    "plugin_icon_data_url",
    // 窗口外壳
    "window_start_dragging",
    "window_minimize",
    "window_toggle_maximize",
    "window_is_maximized",
    "window_close",
    // 不含 `window_set_backdrop`：插件窗口的背板只由宿主建窗决定（`app` 外壳），
    // 透明无框窗口挂上背板就会露出插件没画的底色与黑角（用户 11-03 硬约束）。
    // 主题 / 语言 / 偏好只读与日志
    "window_get_system_theme",
    "app_get_system_locale",
    "ui_pref_get",
    "ui_pref_list",
    "ui_font_load",
    // 插件窗口与主窗口共用入口，Linux 上同样要知道是否锁定低图形模式（只读、不含隐私）
    "graphics_capability_probe",
    // Linux 上插件窗口的系统文件框走这条（其它平台仍走 capability 里的 dialog:allow-open / allow-save）
    "native_file_dialog_pick",
    // 用户主题只读：workspace-* 弹出窗口要套同一套主题（壳页本身不挂 SkinBridge）
    "ui_theme_load",
    "ui_theme_asset_read",
    // 与侧栏 bridge.ready 的 `user` 同一结构：user_id / tenant_id / device_id，不含 token
    "auth_get_active_identity",
    "auth_get_scope_token",
    "app_frontend_log",
    "app_dev_log",
];

/// 终端版专注选择小窗（`focus-picker-*`）可调用的全部命令。
///
/// 不含终端、文件类命令（小窗只选显示器与窗口），也不含 `window_set_backdrop`
/// （小窗是带标题栏的普通窗口，背板由宿主建窗决定）。
pub(crate) const FOCUS_PICKER_WINDOW_COMMANDS: &[&str] = &[
    // 候选与缩略图；列不出画面时问一下能不能盯（只读）
    "focus_list_targets",
    "focus_capabilities",
    "focus_preview",
    // 本次选择：宿主按调用方 label 核对 pick_id
    "focus_pick_bootstrap",
    "focus_pick_submit",
    "focus_pick_cancel",
    // 主题 / 语言 / 偏好只读与日志
    "window_get_system_theme",
    "app_get_system_locale",
    "ui_pref_get",
    "ui_pref_list",
    "ui_font_load",
    "ui_theme_load",
    "ui_theme_asset_read",
    "app_frontend_log",
    "app_dev_log",
];

/// 只允许应用界面（`main` / `workspace-*`）调用的命令（Q324：代码托管凭据导入、设备码登录；
/// Q457：插件工作室的授权、预览与开发版安装；应用内更新的后台下载与安装、退出时静默安装的登记）。
///
/// 新增命令时同时在 `command-policy.json` 给该条目写 `"caller": "surface"`；
/// `check-structure` 校验已注册命令两边相等。`forge_import_*` 两条尚未实现，是预留名
/// （`scripts/command-surface.mjs` 的 `RESERVED_SURFACE_COMMANDS`），先在运行期兜底拦住。
pub(crate) const SURFACE_ONLY_COMMANDS: &[&str] = &[
    "forge_import_prepare",
    "forge_import_confirm",
    "forge_oauth_start",
    "forge_oauth_poll",
    "forge_oauth_cancel",
    // Q333：起 gh 子进程读本人的 gh 登录并导入成代码托管账号，属于凭据导入；
    // 插件窗口 / 网页 WebView 能调就等于能在用户不知情时把凭据收进来，只许界面发起。
    "forge_gh_import",
    // Q-150：同上，读的是本人的 glab 登录。
    "forge_glab_import",
    // Q457 8-4：预览只能由用户在工作室面板上启动。开授权、起预览、装开发版都会把本地工程
    // 当成插件跑起来，插件窗口 / 网页 WebView 能调就等于插件能自己拉起任意本地代码。
    "plugin_studio_preview_start",
    "plugin_studio_grant_open",
    "plugin_studio_dev_install",
    // Q-104：转发登录 / 改密 / 登出并替调用方带上受信设备凭证；别的 label 能调就能借本机凭证撞库。
    "credential_device_trust_op",
    // Q459：窗口中继的主窗口一端（应答、事件回推）；别的 label 能调就能冒充主窗口回结论。
    // 实现里另有 `label == main` 的硬校验。
    "plugin_window_relay_main",
    // 应用内更新：后台下载安装包、查询已就绪的包、启动安装包并退出应用。别的 label 能调就能在用户
    // 不知情时把应用关掉重装。实现里另有 `label == main` 的硬校验。
    "updates_background_download",
    "updates_staged_get",
    "updates_staged_install",
    // Linux 应用内更新：宿主查更新、读本机的包类型和修订号。实现里同样只认 `main`。
    "updates_check",
    "updates_package_identity",
    // 应用内更新 U2：登记「退出时静默安装这一版」。别的 label 能调就能让宿主在用户退出时
    // 装上一个策略并不允许静默安装的版本。实现里同样只认 `main`。
    "update_exit_install_set",
    // 0.4.6 主题导出：把主题写成 `.sdt` 到任意路径，路径只应来自系统保存对话框。插件窗口 /
    // 网页 WebView 能调就等于能把文件写到用户没选过的位置。
    "ui_theme_export",
    // 0.4.6 输入框截图：整屏画面与截图结果只给应用界面。插件窗口 / 网页 WebView 能调就等于能在
    // 用户不知情时截屏、改全局快捷键；框选窗口也不能调（它只管自己那块屏）。
    "screenshot_settings_get",
    "screenshot_settings_set",
    "screenshot_hotkey_suspend",
    "screenshot_start",
    "screenshot_result_take",
    // Me 本地模型核心（D3b）：写模型 Key、改配置文档、信任插件 / Key 地址、清用量都只能由用户
    // 在界面上发起；插件窗口 / 网页 WebView 能调就能绕过两道确认，自己给自己授信。
    "me_core_restart",
    "me_core_key_set",
    "me_core_key_delete",
    "me_core_config_request",
    "me_key_origins_list",
    "me_key_origins_trust",
    "me_key_origins_untrust",
];

/// 调用方是否为应用界面窗口。故意不复用 `is_workspace_window`：这里是安全白名单，
/// 判定式写死在本模块，别处放宽工作区窗口的定义不会连带放宽它。
fn is_surface_caller(label: &str) -> bool {
    label == MAIN || label.starts_with(WORKSPACE_PREFIX)
}

/// 调用方 label 是否允许调用该命令。`SURFACE_ONLY_COMMANDS` 只放行应用界面窗口；
/// 截图框选窗口与 `screenshot_overlay_*` 按 [`screenshot::verdict`]；专注选择小窗只放行它的白名单；网页子 WebView（插件网页、浏览器标签及其隐藏 WebView）
/// 全部拒绝；插件窗口只放行白名单；其余窗口不受约束。
pub(crate) fn allows(label: &str, command: &str) -> bool {
    if SURFACE_ONLY_COMMANDS.contains(&command) {
        return is_surface_caller(label);
    }
    if let Some(verdict) = screenshot::verdict(label, command) {
        return verdict;
    }
    if is_focus_picker_window(label) {
        return FOCUS_PICKER_WINDOW_COMMANDS.contains(&command);
    }
    if is_plugin_web_view(label) || is_untrusted_child_webview(label) {
        return false;
    }
    !is_plugin_window(label) || PLUGIN_WINDOW_SHELL_COMMANDS.contains(&command)
}

pub(crate) fn denied(command: &str) -> SerializableError {
    SerializableError::new(
        COMMAND_DENIED_CODE,
        format!("当前窗口不能调用命令 {command}"),
    )
}

/// 包住 `generate_handler!`：插件窗口调用白名单外命令、网页子 WebView 调用任何命令时
/// 直接拒绝，不进入命令实现。
///
/// `lib.rs`：`.invoke_handler(guard::guarded(command_registry::handler()))`。
#[cfg(feature = "gui")]
pub(crate) fn guarded<F>(inner: F) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static
where
    F: Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
{
    move |invoke| {
        let command = invoke.message.command();
        if allows(invoke.message.webview_ref().label(), command) {
            return inner(invoke);
        }
        tracing::warn!(
            command,
            label = invoke.message.webview_ref().label(),
            "restricted webview invoke denied"
        );
        let error = denied(command);
        invoke.resolver.reject(error);
        true
    }
}

#[cfg(test)]
#[path = "guard_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "guard_update_tests.rs"]
mod update_tests;

#[cfg(test)]
#[path = "guard_focus_picker_tests.rs"]
mod focus_picker_tests;

#[path = "guard_screenshot.rs"]
mod screenshot;
