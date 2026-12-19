//! 内嵌浏览器 WebView 的**原生内容快照**。
//!
//! 取代旧的「抓桌面区域再按 bounds 裁剪」方案（遮挡 / 最小化即废、语义上不是
//! 截网页）。Windows 走 WebView2 `ICoreWebView2::CapturePreview` 把当前页面内容
//! 直接渲染成 PNG 字节流——与窗口是否可见 / 被遮挡无关。
//!
//! 平台边界：
//! - Windows：`CapturePreview(PNG, IStream, handler)`。
//! - macOS：`WKWebView.takeSnapshotWithConfiguration` → `NSImage` → PNG bytes。
//! - 其它平台：返回明确的「不支持」结构化错误，由上层透传给 sidecar，不静默降级。

use super::AgentBrowserError;
use std::time::Duration;

/// 原生快照完成的等待上限（含 WebView2 渲染 + 回调）。
#[cfg(any(windows, target_os = "macos"))]
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);

/// 在 tokio 阻塞线程池里跑同步等待，不占 async worker。
///
/// WebView2 的求值 / 快照经 `with_webview` 把 COM 调用派发到 UI 线程，完成回调也在
/// UI 线程触发；这里只把「等回调」的 `recv_timeout` 挪出 worker，最坏 15～20s 的等待
/// 期间同一 runtime 上的其它任务照常推进。
pub(crate) async fn run_blocking<T, F>(op: &'static str, f: F) -> Result<T, AgentBrowserError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AgentBrowserError> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AgentBrowserError::Internal(format!("{op} join: {e}")))?
}

/// 同 [`run_blocking`]，再套一层 async 超时：同步调用自身没有上限（如 `PrintWindow`）
/// 时由这里兜底，超时返回 [`AgentBrowserError::Timeout`]。超时后阻塞线程仍会跑完，
/// 结果被丢弃。目前只有岛形态系统浏览器截图（仅 Windows）使用。
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) async fn run_blocking_with_timeout<T, F>(
    op: &'static str,
    limit: Duration,
    f: F,
) -> Result<T, AgentBrowserError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AgentBrowserError> + Send + 'static,
{
    match tokio::time::timeout(limit, run_blocking(op, f)).await {
        Ok(result) => result,
        Err(_) => Err(AgentBrowserError::Timeout(limit.as_secs())),
    }
}

/// async 上下文用的 [`capture_png`]：等待挪到阻塞线程，超时语义不变。
pub async fn capture_png_async(webview: tauri::Webview) -> Result<Vec<u8>, AgentBrowserError> {
    run_blocking("webview capture", move || capture_png(&webview)).await
}

#[cfg(target_os = "macos")]
type MacosSnapshotResultSlot = std::rc::Rc<std::cell::RefCell<Option<Result<Vec<u8>, String>>>>;

/// 把目标 WebView 的当前页面内容捕获为 PNG 字节。
///
/// 阻塞调用：内部经 `with_webview` 派发到 UI 线程发起捕获并等待原生回调完成，调用方应在
/// 不影响响应性的上下文（Gateway 处理线程）调用。失败 / 不支持时返回结构化
/// [`AgentBrowserError`]。
pub fn capture_png(webview: &tauri::Webview) -> Result<Vec<u8>, AgentBrowserError> {
    capture(webview, false)?.ok_or_else(|| {
        AgentBrowserError::Internal("WebView2 CapturePreview produced no image".to_string())
    })
}

/// 同 [`capture_png`]，但 WebView 当前隐藏时直接返回 `None`：隐藏的 WebView2 不渲染，
/// `CapturePreview` 只会拖到超时。
pub fn capture_png_if_visible(
    webview: &tauri::Webview,
) -> Result<Option<Vec<u8>>, AgentBrowserError> {
    capture(webview, true)
}

fn capture(
    webview: &tauri::Webview,
    require_visible: bool,
) -> Result<Option<Vec<u8>>, AgentBrowserError> {
    #[cfg(windows)]
    {
        capture_png_windows(webview, require_visible)
    }
    // `require_visible` 只为 WebView2 而设（隐藏时不渲染、只会拖到超时）。WKWebView 的
    // `takeSnapshot` 对隐藏窗口照常出图，agent 后台浏览器（`webkit_hidden`）正靠这一点。
    #[cfg(target_os = "macos")]
    {
        let _ = require_visible;
        capture_png_macos(webview).map(Some)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (webview, require_visible);
        Err(AgentBrowserError::Unsupported(
            "内置浏览器原生快照当前仅支持 Windows（WebView2 CapturePreview）与 macOS（WKWebView snapshot）".to_string(),
        ))
    }
}

#[cfg(target_os = "macos")]
fn capture_png_macos(webview: &tauri::Webview) -> Result<Vec<u8>, AgentBrowserError> {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    webview
        .with_webview(move |platform| {
            let result = unsafe { capture_macos_inner(&platform) };
            let _ = tx.send(result);
        })
        .map_err(|e| AgentBrowserError::Internal(format!("with_webview failed: {e}")))?;

    match rx.recv_timeout(CAPTURE_TIMEOUT) {
        Ok(Ok(bytes)) if !bytes.is_empty() => Ok(bytes),
        Ok(Ok(_)) => Err(AgentBrowserError::Internal(
            "WKWebView snapshot produced empty PNG bytes".to_string(),
        )),
        Ok(Err(msg)) => Err(AgentBrowserError::Internal(format!(
            "WKWebView snapshot failed: {msg}"
        ))),
        Err(_) => Err(AgentBrowserError::Timeout(CAPTURE_TIMEOUT.as_secs())),
    }
}

/// # Safety
/// 仅可在 `with_webview` 派发的主线程闭包内调用：`platform.inner()` 必须是当前
/// WebView 对应的有效 `WKWebView*`，且本函数会泵当前主线程 run loop 驱动异步
/// snapshot completion block 返回。
#[cfg(target_os = "macos")]
unsafe fn capture_macos_inner(
    platform: &tauri::webview::PlatformWebview,
) -> Result<Vec<u8>, String> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSImage;
    use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSError, NSRunLoop};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};

    let raw = platform.inner().cast::<WKWebView>();
    let webview = raw
        .as_ref()
        .ok_or_else(|| "WKWebView pointer is null".to_string())?;
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| "WKWebView snapshot must run on the main thread".to_string())?;
    let configuration = WKSnapshotConfiguration::new(mtm);
    let result_slot: MacosSnapshotResultSlot = Rc::new(RefCell::new(None));
    let result_capture = result_slot.clone();

    let handler = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        let next = if let Some(error) = unsafe { error.as_ref() } {
            Err(error.localizedDescription().to_string())
        } else if let Some(image) = unsafe { image.as_ref() } {
            nsimage_to_png_bytes(image)
        } else {
            Err("WKWebView snapshot returned nil image".to_string())
        };
        *result_capture.borrow_mut() = Some(next);
    });

    webview.takeSnapshotWithConfiguration_completionHandler(Some(&configuration), &handler);

    let run_loop = NSRunLoop::currentRunLoop();
    let deadline = Instant::now() + CAPTURE_TIMEOUT;
    while result_slot.borrow().is_none() {
        if Instant::now() >= deadline {
            return Err(format!(
                "WKWebView snapshot timed out after {}s",
                CAPTURE_TIMEOUT.as_secs()
            ));
        }
        let until = NSDate::dateWithTimeIntervalSinceNow(0.01);
        run_loop.runMode_beforeDate(NSDefaultRunLoopMode, &until);
        std::thread::sleep(Duration::from_millis(1));
    }

    let result = result_slot
        .borrow_mut()
        .take()
        .expect("result slot was checked above");
    result
}

#[cfg(target_os = "macos")]
fn nsimage_to_png_bytes(image: &objc2_app_kit::NSImage) -> Result<Vec<u8>, String> {
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey};
    use objc2_foundation::NSDictionary;

    let tiff = image
        .TIFFRepresentation()
        .ok_or_else(|| "NSImage TIFFRepresentation returned nil".to_string())?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)
        .ok_or_else(|| "NSBitmapImageRep could not decode TIFF data".to_string())?;
    let properties = NSDictionary::<NSBitmapImageRepPropertyKey, AnyObject>::dictionary();
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties)
    }
    .ok_or_else(|| "NSBitmapImageRep PNG representation returned nil".to_string())?;
    nsdata_to_vec(&png)
}

#[cfg(target_os = "macos")]
fn nsdata_to_vec(data: &objc2_foundation::NSData) -> Result<Vec<u8>, String> {
    use core::ffi::c_void;
    use core::ptr::NonNull;

    let len = data.length();
    let mut bytes = vec![0u8; len];
    if len == 0 {
        return Ok(bytes);
    }
    let ptr = NonNull::new(bytes.as_mut_ptr().cast::<c_void>())
        .ok_or_else(|| "NSData output buffer pointer is null".to_string())?;
    unsafe { data.getBytes_length(ptr, data.length()) };
    Ok(bytes)
}

#[cfg(windows)]
type CaptureOutcome = Result<Option<Vec<u8>>, String>;

#[cfg(windows)]
fn capture_png_windows(
    webview: &tauri::Webview,
    require_visible: bool,
) -> Result<Option<Vec<u8>>, AgentBrowserError> {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<CaptureOutcome>();
    webview
        .with_webview(move |platform| {
            let fail_tx = tx.clone();
            if let Err(e) = unsafe { start_capture(&platform, require_visible, tx) } {
                let _ = fail_tx.send(Err(e.to_string()));
            }
        })
        .map_err(|e| AgentBrowserError::Internal(format!("with_webview failed: {e}")))?;

    wait_capture(&rx, CAPTURE_TIMEOUT)
}

/// 等待快照回调并映射结果；超时返回 `Timeout(limit 秒)`。
#[cfg(windows)]
fn wait_capture(
    rx: &std::sync::mpsc::Receiver<CaptureOutcome>,
    limit: Duration,
) -> Result<Option<Vec<u8>>, AgentBrowserError> {
    match rx.recv_timeout(limit) {
        Ok(Ok(None)) => Ok(None),
        Ok(Ok(Some(bytes))) if !bytes.is_empty() => Ok(Some(bytes)),
        Ok(Ok(Some(_))) => Err(AgentBrowserError::Internal(
            "WebView2 CapturePreview produced an empty stream".to_string(),
        )),
        Ok(Err(msg)) => Err(AgentBrowserError::Internal(format!(
            "WebView2 CapturePreview failed: {msg}"
        ))),
        Err(_) => Err(AgentBrowserError::Timeout(limit.as_secs())),
    }
}

/// 在 UI 线程发起 `CapturePreview` 后立即返回，结果由完成回调经 `tx` 送回。
///
/// 不能用 `wait_for_async_operation`：它在 UI 线程上嵌套一个无超时的消息泵，回调不来
/// （如 WebView 已隐藏）就永远不退出，tao 事件循环随之停摆，所有 WebView 的
/// show / create / navigate 都会卡死。
///
/// # Safety
/// 仅可在 `with_webview` 派发的 UI 线程闭包内调用：此时 COM 已初始化、
/// `platform` 在闭包期内有效。
#[cfg(windows)]
unsafe fn start_capture(
    platform: &tauri::webview::PlatformWebview,
    require_visible: bool,
    tx: std::sync::mpsc::Sender<CaptureOutcome>,
) -> windows_core::Result<()> {
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows::core::BOOL;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;

    let controller = platform.controller();
    if require_visible {
        let mut visible = BOOL::default();
        controller.IsVisible(&mut visible)?;
        if !visible.as_bool() {
            let _ = tx.send(Ok(None));
            return Ok(());
        }
    }
    let core = controller.CoreWebView2()?;
    // 自增长的内存流；fdeleteonrelease=true → 最后一个 IStream 引用释放时自动回收
    // 底层 HGLOBAL，无需手工 GlobalFree。
    let stream = CreateStreamOnHGlobal(HGLOBAL(std::ptr::null_mut()), true)?;
    let read_from = stream.clone();
    let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
        let outcome = result
            .and_then(|()| read_stream(&read_from))
            .map(Some)
            .map_err(|e| e.to_string());
        let _ = tx.send(outcome);
        Ok(())
    }));
    core.CapturePreview(
        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
        &stream,
        &handler,
    )
}

/// 从内存 `IStream` 顺序读出全部字节。
///
/// # Safety
/// `stream` 必须是有效的 COM `IStream`（由 [`start_capture`] 在同一 UI 线程创建）。
#[cfg(windows)]
unsafe fn read_stream(
    stream: &windows::Win32::System::Com::IStream,
) -> windows_core::Result<Vec<u8>> {
    use windows::Win32::System::Com::STREAM_SEEK_SET;

    stream.Seek(0, STREAM_SEEK_SET, None)?;
    let mut out = Vec::new();
    let mut chunk = [0u8; 16_384];
    loop {
        let mut read: u32 = 0;
        stream
            .Read(
                chunk.as_mut_ptr() as *mut core::ffi::c_void,
                chunk.len() as u32,
                Some(&mut read),
            )
            .ok()?;
        if read == 0 {
            break;
        }
        out.extend_from_slice(&chunk[..read as usize]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// 测试里的短超时：只需远小于正式常量，避免单测拖慢。
    const SHORT_WAIT: Duration = Duration::from_millis(50);
    /// 等待「另一个任务已推进」信号的上限；拿不到就说明 worker 被占住。
    const PROGRESS_WAIT: Duration = Duration::from_secs(2);
    /// 模拟「比超时更慢」的同步调用；runtime 关闭时会等它跑完，故取得尽量短。
    const SLOW_OP: Duration = Duration::from_millis(300);

    /// 阻塞闭包等「同 runtime 上另一个任务」发来的信号：若等待仍占着唯一的
    /// current_thread worker，那个任务根本跑不起来，闭包只能超时。
    #[tokio::test(flavor = "current_thread")]
    async fn run_blocking_keeps_current_thread_runtime_responsive() {
        let (progress_tx, progress_rx) = mpsc::channel::<()>();
        let ticker = tokio::spawn(async move {
            tokio::task::yield_now().await;
            let _ = progress_tx.send(());
        });
        let waited = run_blocking("test wait", move || {
            progress_rx
                .recv_timeout(PROGRESS_WAIT)
                .map_err(|_| AgentBrowserError::Timeout(PROGRESS_WAIT.as_secs()))
        })
        .await;
        assert!(waited.is_ok(), "other task must advance during the wait");
        ticker.await.unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn run_blocking_with_timeout_returns_timeout_without_blocking() {
        let (progress_tx, progress_rx) = tokio::sync::oneshot::channel::<()>();
        let ticker = tokio::spawn(async move {
            let _ = progress_tx.send(());
        });
        let result = run_blocking_with_timeout("test slow", SHORT_WAIT, || {
            std::thread::sleep(SLOW_OP);
            Ok(())
        })
        .await;
        assert!(matches!(result, Err(AgentBrowserError::Timeout(s)) if s == SHORT_WAIT.as_secs()));
        ticker.await.unwrap();
        assert!(progress_rx.await.is_ok());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn run_blocking_maps_panic_to_internal_join_error() {
        let result: Result<(), _> = run_blocking("test panic", || panic!("boom")).await;
        assert!(
            matches!(result, Err(AgentBrowserError::Internal(m)) if m.contains("test panic join"))
        );
    }

    #[cfg(windows)]
    #[tokio::test(flavor = "current_thread")]
    async fn wait_capture_times_out_off_worker() {
        let (tx, rx) = mpsc::channel::<CaptureOutcome>();
        let (progress_tx, progress_rx) = tokio::sync::oneshot::channel::<()>();
        let ticker = tokio::spawn(async move {
            let _ = progress_tx.send(());
        });
        // 保留 tx：模拟回调迟迟不来，而不是通道断开。
        let result = run_blocking("test capture", move || wait_capture(&rx, SHORT_WAIT)).await;
        drop(tx);
        assert!(matches!(result, Err(AgentBrowserError::Timeout(s)) if s == SHORT_WAIT.as_secs()));
        ticker.await.unwrap();
        assert!(progress_rx.await.is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn wait_capture_maps_callback_outcomes() {
        let (tx, rx) = mpsc::channel::<CaptureOutcome>();
        tx.send(Ok(Some(vec![1, 2, 3]))).unwrap();
        assert_eq!(wait_capture(&rx, SHORT_WAIT).unwrap(), Some(vec![1, 2, 3]));
        tx.send(Ok(None)).unwrap();
        assert_eq!(wait_capture(&rx, SHORT_WAIT).unwrap(), None);
        tx.send(Ok(Some(Vec::new()))).unwrap();
        assert!(matches!(
            wait_capture(&rx, SHORT_WAIT),
            Err(AgentBrowserError::Internal(_))
        ));
        tx.send(Err("hr".to_string())).unwrap();
        assert!(
            matches!(wait_capture(&rx, SHORT_WAIT), Err(AgentBrowserError::Internal(m)) if m.contains("hr"))
        );
    }
}
