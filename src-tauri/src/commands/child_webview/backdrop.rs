//! Linux：网页标签子视图的不透明垫底（U-15）。
//!
//! 为什么要垫：WebKitGTK 要等加载过文档才往部件上画东西，没有文档时它的 `draw` 什么都不画，
//! `webkit_web_view_set_background_color` 设的底色也没人画。新建的空白标签正是这样：Tauri 不把
//! `about:blank` 交给 wry 加载（tauri-runtime-wry 2.10.1 `lib.rs` 4633 行 `if url != "about:blank"`，
//! wry 0.54.4 `webkitgtk/mod.rs` 371 行没有 URL 就不 `load_uri`）。子视图在叠放容器的上层，主窗口
//! 又是透明底，这一层不画就会透出窗口后面的桌面。Windows 上 WebView2 不导航也会画
//! `DefaultBackgroundColor`，没有这个问题，所以这里只管 Linux。
//!
//! 做法：`draw` 是 RUN_LAST 信号，普通连接的处理函数先于 WebKit 自己的类处理函数运行；先用子视图
//! 当前的 WebKit 底色（空白页是主题色，网页是白，见 `browser_theme::tab_background_color`）铺满
//! 要重画的区域，WebKit 有内容时照常画在上面。底色不是完全不透明时不垫，「要透明就透明」不变。

/// 只有完全不透明的底色才垫（WebKit 的 RGBA 分量是 0～1）。
const OPAQUE_ALPHA: f64 = 1.0;

/// 要垫的颜色 `[r, g, b, a]`（0～1）；不是完全不透明时返回 `None`，不垫。
pub(super) fn backdrop_rgba(rgba: [f64; 4]) -> Option<[f64; 4]> {
    let [_, _, _, alpha] = rgba;
    (alpha >= OPAQUE_ALPHA).then_some(rgba)
}

/// 给子视图挂上垫底。只在主线程上、子视图建好时调用一次。
#[cfg(target_os = "linux")]
pub(super) fn install(view: &webkit2gtk::WebView) {
    use gtk::prelude::WidgetExt;
    use webkit2gtk::WebViewExt;

    view.connect_draw(|view, cr| {
        let color = view.background_color();
        if let Some([red, green, blue, alpha]) =
            backdrop_rgba([color.red(), color.green(), color.blue(), color.alpha()])
        {
            paint(cr, red, green, blue, alpha);
        }
        gtk::glib::Propagation::Proceed
    });
}

/// 铺满本次要重画的区域；画笔状态还给后面的 WebKit 类处理函数。
#[cfg(target_os = "linux")]
fn paint(cr: &gtk::cairo::Context, red: f64, green: f64, blue: f64, alpha: f64) {
    if let Err(error) = cr.save() {
        tracing::warn!(target: super::LOG_TARGET, %error, "backdrop: save cairo state failed");
        return;
    }
    cr.set_source_rgba(red, green, blue, alpha);
    if let Err(error) = cr.paint() {
        tracing::warn!(target: super::LOG_TARGET, %error, "backdrop: paint failed");
    }
    if let Err(error) = cr.restore() {
        tracing::warn!(target: super::LOG_TARGET, %error, "backdrop: restore cairo state failed");
    }
}

/// 底色改了以后（主题切换、复用标签）重画一次：没有文档时 WebKit 不会因为换底色自己重画。
#[cfg(target_os = "linux")]
pub(super) fn refresh(webview: &tauri::Webview) -> tauri::Result<()> {
    use gtk::prelude::WidgetExt;

    webview.with_webview(|platform| platform.inner().queue_draw())
}
