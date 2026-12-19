//! 用户标签隐藏时的截图：临时在父窗口客户区外渲染，截完恢复。
//!
//! 隐藏的 WebView2 不合成新画面，`CapturePreview` 只会等到超时。这里的做法：
//! 1. 先把 WebView 挪到父窗口客户区外（子窗口被裁掉，用户看不到），再设为可见；
//! 2. 等页面出两帧（上限 [`FRAME_WAIT`]），调 `CapturePreview`（上限 [`HIDDEN_CAPTURE_TIMEOUT`]）；
//! 3. 先隐藏，再还原位置，顺序反过来会闪一下。
//!
//! 截图期间前端发来的 bounds / 显隐请求（`browser_tab_set_bounds` / `set_visible`）先记下不执行，
//! 恢复时按最后一次请求落实：用户在这期间切回了该标签，恢复后就是可见的。
//!
//! 副作用：页面会收到一对 `visibilitychange`（hidden → visible → hidden）。主窗口最小化时一定截不到，
//! 直接报错不尝试。

use super::{capture, user_tab, AgentBrowserError};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{PhysicalPosition, Position, Rect};

/// 挪出客户区时，在 WebView 自身宽高之外再留的物理像素，保证整块都落在客户区外。
const OFFSCREEN_MARGIN_PX: i32 = 64;
/// 设为可见后等页面出帧的上限；超时也继续截，由截图结果说话。
pub const FRAME_WAIT: Duration = Duration::from_millis(1500);
/// 屏幕外渲染时 `CapturePreview` 的等待上限（比可见时的 20s 短：拖久了标签一直处于可见态）。
pub const HIDDEN_CAPTURE_TIMEOUT: Duration = Duration::from_secs(5);
/// 等两帧：页面刚变可见时第一帧可能还是旧合成结果。页面侧另有同值兜底，避免 rAF 不来时干等。
const FRAME_WAIT_SCRIPT: &str = "new Promise((resolve) => { let done = false; \
const finish = () => { if (!done) { done = true; resolve(true); } }; \
requestAnimationFrame(() => requestAnimationFrame(finish)); setTimeout(finish, 1500); })";
/// 不做屏幕外截图的系统（取值同 [`std::env::consts::OS`]）。Linux 上内嵌视图由 `commands::child_webview`
/// 摆在叠放容器里，「挪出客户区再显示」这套做法没在那上面试过，首版直接报「标签不可见」。
const NO_OFFSCREEN_OS: &[&str] = &["linux"];

/// 截图期间收到的前端请求；`None` 表示期间没有收到该类请求。
#[derive(Clone, Copy, Debug, Default)]
pub struct Deferred {
    pub bounds: Option<Rect>,
    pub visible: Option<bool>,
}

/// 截完后要恢复成的状态。
#[derive(Clone, Copy, Debug)]
pub struct RestorePlan {
    pub bounds: Rect,
    pub visible: bool,
}

fn registry() -> &'static Mutex<HashMap<String, Deferred>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Deferred>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<String, Deferred>> {
    registry()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 该 WebView 正在屏幕外截图时记下前端的 bounds 请求并返回 `true`（调用方不再执行）。
pub fn defer_bounds(label: &str, bounds: Rect) -> bool {
    match lock().get_mut(label) {
        Some(entry) => {
            entry.bounds = Some(bounds);
            true
        }
        None => false,
    }
}

/// 同 [`defer_bounds`]，记显隐请求。
pub fn defer_visible(label: &str, visible: bool) -> bool {
    match lock().get_mut(label) {
        Some(entry) => {
            entry.visible = Some(visible);
            true
        }
        None => false,
    }
}

/// 同 [`defer_bounds`]，同时记「要显示」（复用已有标签重新打开时）。
pub fn defer_show(label: &str, bounds: Rect) -> bool {
    match lock().get_mut(label) {
        Some(entry) => {
            entry.bounds = Some(bounds);
            entry.visible = Some(true);
            true
        }
        None => false,
    }
}

/// 登记开始截图；同一个 WebView 已在截时拒绝，避免两次截图互相还原错位置。
fn begin(label: &str) -> Result<(), AgentBrowserError> {
    let mut map = lock();
    if map.contains_key(label) {
        return Err(hidden_error("另一次截图正在进行"));
    }
    map.insert(label.to_string(), Deferred::default());
    Ok(())
}

/// 撤销登记并在持锁期间执行恢复：期间到达的前端请求排在恢复之后执行，不会被旧值覆盖。
fn finish(label: &str, original: Rect, restore: impl FnOnce(RestorePlan)) {
    let mut map = lock();
    let deferred = map.remove(label).unwrap_or_default();
    restore(restore_plan(original, &deferred));
}

/// 恢复目标：期间有新请求按最后一次，否则回到截图前（位置还原、保持隐藏）。
pub fn restore_plan(original: Rect, deferred: &Deferred) -> RestorePlan {
    RestorePlan {
        bounds: deferred.bounds.unwrap_or(original),
        visible: deferred.visible.unwrap_or(false),
    }
}

/// 尺寸不变、整块移到父窗口客户区左上方之外。
pub fn offscreen_rect(original: Rect, width: u32, height: u32) -> Rect {
    let span = |len: u32| i32::try_from(len).unwrap_or(i32::MAX / 2);
    Rect {
        position: Position::Physical(PhysicalPosition::new(
            span(width)
                .saturating_add(OFFSCREEN_MARGIN_PX)
                .saturating_neg(),
            span(height)
                .saturating_add(OFFSCREEN_MARGIN_PX)
                .saturating_neg(),
        )),
        size: original.size,
    }
}

/// 纯函数：这个系统上做不做屏幕外截图。
pub fn offscreen_capture_on(os: &str) -> bool {
    !NO_OFFSCREEN_OS.contains(&os)
}

fn hidden_error(reason: impl std::fmt::Display) -> AgentBrowserError {
    AgentBrowserError::Unsupported(user_tab::codes::coded(
        user_tab::codes::BROWSER_USER_TAB_HIDDEN,
        format!("用户标签当前不可见，屏幕外截图没有成功（{reason}）；可改用 text 读取，或请用户切回该标签"),
    ))
}

fn native(op: &str, e: tauri::Error) -> AgentBrowserError {
    hidden_error(format!("{op}: {e}"))
}

/// 隐藏标签截图入口，失败一律返回 [`user_tab::codes::BROWSER_USER_TAB_HIDDEN`]（带原因）。
pub async fn capture_hidden_tab(webview: tauri::Webview) -> Result<Vec<u8>, AgentBrowserError> {
    if !offscreen_capture_on(std::env::consts::OS) {
        return Err(hidden_error("这个系统上还不能给没显示的标签截图"));
    }
    if webview.window().is_minimized().unwrap_or(false) {
        return Err(hidden_error("主窗口已最小化"));
    }
    let size = webview.size().map_err(|e| native("size", e))?;
    if size.width == 0 || size.height == 0 {
        return Err(hidden_error("标签还没有布局尺寸"));
    }
    let original = webview.bounds().map_err(|e| native("bounds", e))?;
    let label = webview.label().to_string();
    begin(&label)?;
    let outcome = render_and_capture(&webview, original, size.width, size.height).await;
    finish(&label, original, |plan| {
        // 恢复失败（标签已被关闭等）不影响截图结果，只记日志。
        if let Err(e) = apply_restore(&webview, plan) {
            tracing::warn!(target: "stabledge::agent_browser", label = %label, error = %e, "offscreen capture restore failed");
        }
    });
    outcome
}

async fn render_and_capture(
    webview: &tauri::Webview,
    original: Rect,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, AgentBrowserError> {
    webview
        .set_bounds(offscreen_rect(original, width, height))
        .map_err(|e| native("set_bounds", e))?;
    webview.show().map_err(|e| native("show", e))?;
    let frames = user_tab::cdp::evaluate(webview.clone(), FRAME_WAIT_SCRIPT);
    if tokio::time::timeout(FRAME_WAIT, frames).await.is_err() {
        tracing::warn!(target: "stabledge::agent_browser", "offscreen capture: frame wait timed out");
    }
    let target = webview.clone();
    capture::run_blocking_with_timeout("hidden tab capture", HIDDEN_CAPTURE_TIMEOUT, move || {
        capture::capture_png(&target)
    })
    .await
    .map_err(hidden_error)
}

/// 要保持隐藏：先隐藏再挪回原位；要可见（期间用户切回了该标签）：先挪到位再显示。
fn apply_restore(webview: &tauri::Webview, plan: RestorePlan) -> tauri::Result<()> {
    if plan.visible {
        webview.set_bounds(plan.bounds)?;
        webview.show()
    } else {
        webview.hide()?;
        webview.set_bounds(plan.bounds)
    }
}

#[cfg(test)]
#[path = "offscreen_capture_tests.rs"]
mod tests;
