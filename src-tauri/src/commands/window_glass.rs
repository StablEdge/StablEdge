//! macOS 26+：「窗口背景 = 液态玻璃」档，用 `NSGlassEffectView` 替代 `NSVisualEffectView`。
//!
//! **只有 macOS 需要这一层**（domode 只在 Windows 上开发，Windows 背板由 DWM 决定）。
//! 整个模块只在 `cfg(target_os = "macos")` 下编译。
//!
//! 做法与 `window_vibrancy::apply_vibrancy` 相同：在窗口 contentView 最底层插一个铺满、
//! 随窗口缩放的玻璃视图，WKWebView（背景透明）叠在它上面。
//!
//! - **老系统**：`NSGlassEffectView` 是 macOS 26 才有的类，旧系统上连 `class()` 都会 panic，
//!   所以一律先用 [`supported`]（运行期按类名查）判断；不支持时调用方退回 vibrancy。
//! - **只显隐不摘除**（保护清单 §37）：本模块同时管玻璃和 vibrancy 两种背板层。每种至多建一次，
//!   切档位 / 进岛只改 `hidden`，不 `removeFromSuperview`，见 [`show_only`]。
//! - **主线程**：AppKit 只能在主线程碰；`window_backdrop::apply` 的调用方（同步命令、窗口事件）
//!   本来就在主线程，不在主线程时直接放弃并返回错误，由调用方按不可用处理。

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, NSObjectProtocol};
use objc2::{ClassType, MainThreadMarker};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSColor, NSGlassEffectView, NSGlassEffectViewStyle, NSView,
    NSWindow, NSWindowOrderingMode,
};
use tauri::Window;

/// 运行期按类名判断系统是否提供 `NSGlassEffectView`（macOS 26+）。
pub(crate) fn supported() -> bool {
    AnyClass::get(c"NSGlassEffectView").is_some()
}

fn content_view(window: &Window) -> Option<Retained<NSView>> {
    let ptr = window.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    // SAFETY: `ns_window` 交出的是该 tauri 窗口存活的 NSWindow；调用方保证在主线程。
    let ns: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
    ns.contentView()
}

/// `window_vibrancy` 给自己的 `NSVisualEffectView` 打的 tag（其 `NS_VIEW_TAG_BLUR_VIEW`，
/// crate 没导出），用来数现有的 vibrancy 层。
const VIBRANCY_VIEW_TAG: isize = 91376254;

/// 背板层的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MacLayer {
    Glass,
    Vibrancy,
}

/// 在现有背板层（按 contentView 子视图顺序）里挑要显示的那一层：同种类的第一个；
/// `None` 表示没有，需要新建。其余层一律隐藏。
pub(crate) fn pick_layer(want: MacLayer, layers: &[MacLayer]) -> Option<usize> {
    layers.iter().position(|kind| *kind == want)
}

/// contentView 下的背板层（液态玻璃、window_vibrancy 的 tagged 视图），含已隐藏的。
fn layers(view: &NSView) -> Vec<(MacLayer, Retained<NSView>)> {
    let glass_class = supported().then(NSGlassEffectView::class);
    view.subviews()
        .iter()
        .filter_map(|sub| {
            if glass_class.is_some_and(|class| sub.isKindOfClass(class)) {
                Some((MacLayer::Glass, sub))
            } else if sub.tag() == VIBRANCY_VIEW_TAG {
                Some((MacLayer::Vibrancy, sub))
            } else {
                None
            }
        })
        .collect()
}

/// 只显示第 `keep` 层，其余隐藏。**从不 `removeFromSuperview`**（保护清单 §37）：
/// 摘掉的背板视图当场释放后，AppKit 的约束 / 布局更新和鼠标事件路由还会碰到它，
/// 0.4.5 由此崩在 `objc_initWeak`（切「液态玻璃」、闲置自动换外观）和 `objc_loadWeakRetained`。
/// 每种层至多建一次，之后只切 `hidden`。
fn show_only(layers: &[(MacLayer, Retained<NSView>)], keep: Option<usize>) {
    for (index, (_, view)) in layers.iter().enumerate() {
        let hidden = Some(index) != keep;
        if view.isHidden() != hidden {
            view.setHidden(hidden);
        }
    }
}

/// 隐藏 contentView 下所有背板层（纯色档、进岛）。不在主线程时转交主线程。
pub(crate) fn hide_all(window: &Window) {
    if MainThreadMarker::new().is_none() {
        let target = window.clone();
        if let Err(error) = window.run_on_main_thread(move || hide_all(&target)) {
            tracing::warn!(target: "window_backdrop", %error, "dispatch hide backdrop failed");
        }
        return;
    }
    if let Some(view) = content_view(window) {
        show_only(&layers(&view), None);
    }
}

/// 显示一层 vibrancy：已有就取消隐藏，没有才调 `create`（`window_vibrancy::apply_vibrancy`）新建；
/// 其它层隐藏。
pub(crate) fn show_vibrancy(
    window: &Window,
    create: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if MainThreadMarker::new().is_none() {
        return Err("not on main thread".into());
    }
    let Some(view) = content_view(window) else {
        return Err("no contentView".into());
    };
    let current = layers(&view);
    let kinds: Vec<MacLayer> = current.iter().map(|(kind, _)| *kind).collect();
    if let Some(index) = pick_layer(MacLayer::Vibrancy, &kinds) {
        show_only(&current, Some(index));
        return Ok(());
    }
    show_only(&current, None);
    create()
}

/// 显示一层液态玻璃：已有就取消隐藏，没有才新建；其它层隐藏。
pub(crate) fn show_glass(window: &Window, dark: bool) -> Result<(), String> {
    if !supported() {
        return Err("NSGlassEffectView unavailable (macOS < 26)".into());
    }
    let Some(mtm) = MainThreadMarker::new() else {
        return Err("not on main thread".into());
    };
    let Some(view) = content_view(window) else {
        return Err("no contentView".into());
    };
    let current = layers(&view);
    let kinds: Vec<MacLayer> = current.iter().map(|(kind, _)| *kind).collect();
    if let Some(index) = pick_layer(MacLayer::Glass, &kinds) {
        show_only(&current, Some(index));
        return Ok(());
    }
    show_only(&current, None);

    let glass = NSGlassEffectView::initWithFrame(mtm.alloc(), view.bounds());
    // Regular：带模糊的标准玻璃。Clear 几乎不模糊（苹果只建议用在媒体上），
    // 侧栏文字会被桌面背景吞掉（原型实测）。不加色调，明暗交给网页底色。
    glass.setStyle(NSGlassEffectViewStyle::Regular);
    // 窗口本身有系统圆角，玻璃铺满即可，不再自己切角。
    glass.setCornerRadius(0.0);
    let _ = dark;
    glass.setTintColor(None::<&NSColor>);
    glass.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    view.addSubview_positioned_relativeTo(&glass, NSWindowOrderingMode::Below, None);
    Ok(())
}
