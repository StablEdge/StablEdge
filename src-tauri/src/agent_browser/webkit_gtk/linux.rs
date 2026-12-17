//! Linux：内嵌视图（WebKitGTK）上的带返回值求值和页面快照。
//!
//! - 求值走 `webkit_web_view_evaluate_javascript`，结果用 JavaScriptCore 转成 JSON 文本。交回去的形态和
//!   WebView2 `ExecuteScript` 一样，`dom::parse_envelope` 直接能解。
//! - 快照走 `webkit_web_view_get_snapshot`，只截当前看得见的那一块。主线程上只把像素拷出来，PNG 编码放在
//!   等结果的那个线程上做：前端开着网页标签时每隔几秒要一张，编码不能占主线程。
//!
//! 两个接口都在 GTK 主线程上发起、在主线程上回调，调用线程只等结果，所以**不能在主线程上调**（会一直等到
//! 超时），和 Windows 那边的约束一样。

use crate::agent_browser::AgentBrowserError;
use gtk::glib;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;

/// 求值等回调的上限，和 Windows 上 `dom.rs` 里的同值。
const EVAL_TIMEOUT: Duration = Duration::from_secs(15);
/// 快照等回调的上限，和 Windows 上 `capture.rs` 里的同值。
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);
/// 报错里写的接口名。
const EVAL_API: &str = "WebKitGTK evaluate_javascript";
const SNAPSHOT_API: &str = "WebKitGTK get_snapshot";
/// `jsc_value_to_json` 的缩进：0 是不换行的紧凑 JSON。
const JSON_INDENT: u32 = 0;
/// 结果是 `undefined` 时 JavaScriptCore 不给 JSON；WebView2 这时交回的是 `null`，这里对齐。
const JSON_NULL: &str = "null";
/// GdkPixbuf 只有每个分量 8 位这一种。
const BITS_PER_SAMPLE: i32 = 8;
const RGB_CHANNELS: usize = 3;
const RGBA_CHANNELS: usize = 4;

/// 回调送回来的结果：失败是一句原因。
type Outcome<T> = Result<T, String>;

/// 主线程上从快照里拷出来的像素（GdkPixbuf 的排法：每行 `rowstride` 字节，行尾可能有填充）。
struct Frame {
    pixels: glib::Bytes,
    width: i32,
    height: i32,
    rowstride: i32,
    channels: i32,
    bits: i32,
}

pub(super) fn evaluate(
    webview: &tauri::Webview,
    script: String,
) -> Result<String, AgentBrowserError> {
    use javascriptcore::ValueExt;
    use webkit2gtk::WebViewExt;

    let (tx, rx) = mpsc::channel::<Outcome<String>>();
    webview
        .with_webview(move |platform| {
            // 不指定脚本世界：在页面自己的世界里跑，和 WebView2 `ExecuteScript` 一样。
            platform.inner().evaluate_javascript(
                &script,
                None,
                None,
                gio::Cancellable::NONE,
                move |result| {
                    let outcome = result
                        .map(|value| json_or_null(value.to_json(JSON_INDENT).map(String::from)))
                        .map_err(|e| e.to_string());
                    let _ = tx.send(outcome);
                },
            );
        })
        .map_err(with_webview_failed)?;
    wait(&rx, EVAL_TIMEOUT, EVAL_API)
}

pub(super) fn capture(
    webview: &tauri::Webview,
    require_visible: bool,
) -> Result<Option<Vec<u8>>, AgentBrowserError> {
    use gtk::prelude::WidgetExt;
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

    let (tx, rx) = mpsc::channel::<Outcome<Option<Frame>>>();
    webview
        .with_webview(move |platform| {
            let view = platform.inner();
            // 没显示在界面上（自己或上层部件被隐藏）：不发起快照，交给调用方决定怎么办。
            if require_visible && !view.is_mapped() {
                let _ = tx.send(Ok(None));
                return;
            }
            view.snapshot(
                SnapshotRegion::Visible,
                SnapshotOptions::NONE,
                gio::Cancellable::NONE,
                move |result| {
                    let outcome = result
                        .map_err(|e| e.to_string())
                        .and_then(|surface| read_frame(&surface))
                        .map(Some);
                    let _ = tx.send(outcome);
                },
            );
        })
        .map_err(with_webview_failed)?;
    match wait(&rx, CAPTURE_TIMEOUT, SNAPSHOT_API)? {
        None => Ok(None),
        Some(frame) => encode_png(&frame)
            .map(Some)
            .map_err(|msg| failed(SNAPSHOT_API, &msg)),
    }
}

fn with_webview_failed(e: tauri::Error) -> AgentBrowserError {
    AgentBrowserError::Internal(format!("with_webview failed: {e}"))
}

fn failed(api: &str, msg: &str) -> AgentBrowserError {
    AgentBrowserError::Internal(format!("{api} failed: {msg}"))
}

fn json_or_null(json: Option<String>) -> String {
    json.unwrap_or_else(|| JSON_NULL.to_string())
}

/// 等回调并映射结果；超时返回 `Timeout(limit 秒)`。
fn wait<T>(rx: &Receiver<Outcome<T>>, limit: Duration, api: &str) -> Result<T, AgentBrowserError> {
    match rx.recv_timeout(limit) {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(msg)) => Err(failed(api, &msg)),
        Err(RecvTimeoutError::Timeout) => Err(AgentBrowserError::Timeout(limit.as_secs())),
        // 发起那一步没跑到，或者视图在回调前没了。
        Err(RecvTimeoutError::Disconnected) => {
            Err(failed(api, "dropped before it reported a result"))
        }
    }
}

/// 主线程上调：把快照图面转成 GdkPixbuf 的像素排法（顺带把预乘的透明度还原），拷出来。
fn read_frame(surface: &gtk::cairo::Surface) -> Outcome<Frame> {
    let image = gtk::cairo::ImageSurface::try_from(surface.clone())
        .map_err(|_| "the snapshot is not an image surface".to_string())?;
    let pixbuf = gtk::gdk::pixbuf_get_from_surface(surface, 0, 0, image.width(), image.height())
        .ok_or_else(|| "gdk_pixbuf_get_from_surface returned nothing".to_string())?;
    Ok(Frame {
        pixels: pixbuf.read_pixel_bytes(),
        width: pixbuf.width(),
        height: pixbuf.height(),
        rowstride: pixbuf.rowstride(),
        channels: pixbuf.n_channels(),
        bits: pixbuf.bits_per_sample(),
    })
}

fn encode_png(frame: &Frame) -> Outcome<Vec<u8>> {
    if frame.bits != BITS_PER_SAMPLE {
        return Err(format!("unexpected sample depth: {}", frame.bits));
    }
    let positive = |value: i32| {
        u32::try_from(value)
            .ok()
            .filter(|v| *v > 0)
            .ok_or_else(|| format!("unexpected snapshot geometry: {value}"))
    };
    png_from_rows(
        &frame.pixels,
        positive(frame.width)?,
        positive(frame.height)?,
        positive(frame.rowstride)? as usize,
        positive(frame.channels)? as usize,
    )
}

/// 去掉每行行尾的填充，编成 PNG。压缩取最快的一档：这张图马上会被再编码或落盘，不值得多花时间。
fn png_from_rows(
    pixels: &[u8],
    width: u32,
    height: u32,
    rowstride: usize,
    channels: usize,
) -> Outcome<Vec<u8>> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::{ColorType, ImageEncoder};

    let color = match channels {
        RGB_CHANNELS => ColorType::Rgb8,
        RGBA_CHANNELS => ColorType::Rgba8,
        other => return Err(format!("unexpected channel count: {other}")),
    };
    let (columns, rows) = (width as usize, height as usize);
    let row_len = columns * channels;
    // 最后一行可以没有行尾填充。
    let fits = columns > 0
        && rows > 0
        && rowstride >= row_len
        && pixels.len() >= (rows - 1) * rowstride + row_len;
    if !fits {
        return Err(format!(
            "pixel buffer does not match {width}x{height} (stride {rowstride}, {} bytes)",
            pixels.len()
        ));
    }
    let mut tight = Vec::with_capacity(row_len * rows);
    for row in 0..rows {
        let start = row * rowstride;
        tight.extend_from_slice(&pixels[start..start + row_len]);
    }
    let mut png = Vec::new();
    PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Adaptive)
        .write_image(&tight, width, height, color)
        .map_err(|e| e.to_string())?;
    Ok(png)
}

#[cfg(test)]
#[path = "linux_tests.rs"]
mod tests;
