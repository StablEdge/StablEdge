//! `WindowSpec` → 原生窗口。先隐藏创建 → WebView 底色 / 背板 / 圆角 → 摆位 → 等壳页就绪后
//! 由 `plugin_window_reveal` 显示（[`super::reveal_gate`]，超时由宿主兜底显示），避免首帧白闪与空窗。
//!
//! 透明无框窗口（[`WindowSpec::is_transparent_frameless`]）除插件自绘内容外必须全透明：
//! 不挂背板、不切系统圆角、WebView2 默认背景色设为全透明（用户 11-03 硬约束）。

#[cfg(feature = "gui")]
use tauri::webview::Color;
#[cfg(feature = "gui")]
use tauri::{
    AppHandle, PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use super::codes;
use super::geometry::{Point, Size as PxSize};
use super::spec::WindowSpec;
use crate::commands::error::SerializableError;

/// 透明无框窗口的 WebView2 默认背景：alpha 0，首帧前与页面未画处都透出桌面。
const TRANSPARENT_WEBVIEW_BACKGROUND: Color = Color(0, 0, 0, 0);

/// 建窗参数：位置与尺寸都是物理像素（已按目标显示器夹紧）。
pub(super) struct Placement {
    pub origin: Point,
    pub size: PxSize,
    pub scale: f64,
    /// 只有用户操作触发时才抢焦点；随启动自动打开的窗口不抢。
    pub focus: bool,
}

/// 由规格算出的原生窗口参数（纯函数，便于单测）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct BuildParams {
    pub decorations: bool,
    pub transparent: bool,
    pub shadow: bool,
    pub always_on_top: bool,
    pub skip_taskbar: bool,
    pub focused: bool,
    /// 恒为 `false`：壳页就绪（或宿主兜底超时）后才显示。
    pub visible: bool,
    pub backdrop: bool,
    pub rounded_corners: bool,
    /// `Some` 时建窗后把 WebView 默认背景设成该色。
    pub webview_background: Option<Color>,
}

pub(super) fn build_params(spec: &WindowSpec, focus: bool, topmost_yielding: bool) -> BuildParams {
    BuildParams {
        decorations: spec.decorations(),
        transparent: spec.window_transparent(),
        shadow: spec.shadow,
        always_on_top: spec.always_on_top && !topmost_yielding,
        skip_taskbar: !spec.taskbar,
        focused: focus,
        visible: false,
        backdrop: spec.uses_backdrop(),
        rounded_corners: spec.rounded_corners,
        webview_background: spec
            .is_transparent_frameless()
            .then_some(TRANSPARENT_WEBVIEW_BACKGROUND),
    }
}

pub(super) fn build(
    app: &AppHandle,
    label: &str,
    spec: &WindowSpec,
    placement: &Placement,
) -> Result<WebviewWindow, SerializableError> {
    let params = build_params(spec, placement.focus, super::topmost::yielding());
    tracing::debug!(
        chrome = ?spec.chrome,
        transparent = params.transparent,
        transparent_frameless = spec.is_transparent_frameless(),
        always_on_top = params.always_on_top,
        backdrop = params.backdrop,
        rounded_corners = params.rounded_corners,
        "plugin window effective capabilities"
    );
    let logical_w = f64::from(placement.size.width) / placement.scale;
    let logical_h = f64::from(placement.size.height) / placement.scale;
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title(&spec.title)
        .inner_size(logical_w, logical_h)
        .min_inner_size(
            f64::from(spec.min_size.width),
            f64::from(spec.min_size.height),
        )
        .resizable(spec.resizable)
        .decorations(params.decorations)
        .transparent(params.transparent)
        .shadow(params.shadow)
        .always_on_top(params.always_on_top)
        .skip_taskbar(params.skip_taskbar)
        .focused(params.focused)
        .visible(params.visible);
    if let Some(max) = spec.max_size {
        builder = builder.max_inner_size(f64::from(max.width), f64::from(max.height));
    }
    let created = builder
        .build()
        .map_err(|error| codes::open_failed("build", error))?;
    let webview = AsRef::<tauri::Webview>::as_ref(&created);
    // 只设 WebView 层：`WebviewWindow::set_background_color` 会连窗口层一起设，而 Windows
    // 窗口层忽略 alpha，透明色会变成不透明黑底。
    if let Some(color) = params.webview_background {
        if let Err(error) = webview.set_background_color(Some(color)) {
            tracing::warn!(%error, "plugin window webview background not applied");
        }
    }
    let host = webview.window();
    crate::commands::window_workspace::apply_app_icon(&host);
    if params.backdrop {
        let dark = matches!(created.theme(), Ok(tauri::Theme::Dark));
        let _ = crate::commands::window::apply_window_backdrop(&host, dark);
    }
    if params.rounded_corners {
        crate::commands::window_form::set_rounded_corners(&host, true);
    }
    super::position::note_host_move(label);
    let size = PhysicalSize::new(placement.size.width, placement.size.height);
    let origin = PhysicalPosition::new(placement.origin.x, placement.origin.y);
    let placed = created
        .set_size(Size::Physical(size))
        .and_then(|()| created.set_position(Position::Physical(origin)));
    if let Err(error) = placed {
        let _ = created.destroy();
        return Err(codes::open_failed("place", error));
    }
    // 显示与聚焦都交给 reveal_gate：壳页就绪后自己 reveal，否则超时强制显示。
    super::reveal_gate::schedule(app, label, placement.focus);
    Ok(created)
}

#[cfg(test)]
#[path = "builder_tests.rs"]
mod tests;
