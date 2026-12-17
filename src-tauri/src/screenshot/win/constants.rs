//! 截图功能的常量：默认快捷键、各项等待与上限、偏好键名。

use std::time::Duration;

/// 偏好库里没有 `screenshot.hotkey` 这一行时用的快捷键。
pub(crate) const DEFAULT_HOTKEY: &str = "Alt+A";

/// 偏好键（`<user_root>/ui_prefs.db` 的 `preferences` 表，按账号存）。只经 `screenshot_settings_set` 写。
pub(crate) const PREF_HOTKEY: &str = "screenshot.hotkey";
pub(crate) const PREF_HIDE_WINDOW: &str = "screenshot.hide_window";
pub(crate) const PREF_AUTO_SEND: &str = "screenshot.auto_send";
/// 原生覆盖层记住的涂抹马赛克笔触档（small | medium | large）：在工具条上点选时由覆盖层直接写，
/// 不走设置命令。WebView 退路仍用自己的 localStorage，0.4.7 删退路时一并去掉。
pub(crate) const PREF_MOSAIC_BRUSH: &str = "screenshot.mosaic_brush";
/// 两个开关的缺省值：都关。
pub(crate) const DEFAULT_HIDE_WINDOW: bool = false;
pub(crate) const DEFAULT_AUTO_SEND: bool = false;
/// 布尔偏好的存储写法。
pub(crate) const PREF_TRUE: &str = "true";
pub(crate) const PREF_FALSE: &str = "false";

/// 隐藏本应用窗口后等这么久再取帧：系统的窗口淡出动画要这么长，早取会截到半透明的窗口。
pub(crate) const HIDE_SETTLE: Duration = Duration::from_millis(200);
/// 框选窗口全部画好首帧的期限；超时整体取消并报 `SCREENSHOT_OVERLAY_FAILED`。
pub(crate) const OVERLAY_READY_TIMEOUT: Duration = Duration::from_secs(8);
/// 结果暂存多久没人取就丢掉。
pub(crate) const RESULT_TTL: Duration = Duration::from_secs(60);
/// 录制改键时暂停快捷键，前端忘了恢复时宿主这么久后自己恢复。
pub(crate) const SUSPEND_AUTO_RESUME: Duration = Duration::from_secs(30);
/// 会话期间每隔这么久比一次显示器布局，变了（插拔、改分辨率）就取消本次会话。
pub(crate) const DISPLAY_POLL_INTERVAL: Duration = Duration::from_secs(1);

/// 提交的 PNG 字节上限：选区 PNG 一般几 MB，三块 4K 屏整屏也到不了这么大。
pub(crate) const RESULT_MAX_BYTES: usize = 40 * 1024 * 1024;

/// 框选覆盖层用哪套实现。默认原生（Direct2D 自建窗口）；旧的 WebView 框选窗口留作退路，0.4.7 删。
/// 出包前实测原生版不稳时，把这里改成 `true` 就整体退回旧路径。
pub(crate) const DEFAULT_WEBVIEW_OVERLAY: bool = false;
/// 不重编也能切换（实测前后对比、现场退路）：设成 `webview` 走旧路径，设成 `native` 走原生，
/// 其余值或不设按 [`DEFAULT_WEBVIEW_OVERLAY`]。环境变量在应用启动时继承，改了要重开应用。
pub(crate) const OVERLAY_ENGINE_ENV: &str = "STABLEDGE_SCREENSHOT_OVERLAY";
pub(crate) const OVERLAY_ENGINE_WEBVIEW: &str = "webview";
pub(crate) const OVERLAY_ENGINE_NATIVE: &str = "native";

/// 框选窗口建窗时的标题（不显示：无边框、不进任务栏），用产品名。
pub(crate) const OVERLAY_TITLE: &str = crate::brand::DISPLAY_NAME;
