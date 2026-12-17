//! `/secure/screenshot` 路由。
//!
//! 截图落在 `{conversations_dir}/{thread_id}/in/`，与桌面端的输入附件、渠道入站附件同一处。
//! **不要**改回工作区里的 `.stabledge/.cache/image/`：那是 `fs_guard` 的硬拦截私有目录，
//! Agent 读不到自己刚截的图，`read` / `shell_execute` / `artifact_report` 会全部被拒。
//!
//! 能不能截先看宿主能力（`host::capabilities::current().screen_capture`），两种宿主同一套判断：
//! 没有屏幕回 `SCREEN_NO_DISPLAY`（409），没有权限回 `SCREEN_NO_PERMISSION`（403），本平台没有
//! 实现回 `SCREEN_UNSUPPORTED`（501），列出来 0 块显示器也算没有屏幕；取帧失败回
//! `SCREEN_CAPTURE_FAILED`（500）。这几种错误体是 `{success:false, code, message, error:{type, code, message}}`，
//! 其余（缺 `thread_id`、序号越界、落盘失败）仍走网关统一错误体。

use super::super::SecurityState;
use crate::commands::file_manager::manifest::thread_in_dir;
use crate::host::capabilities::{self, ScreenCap};
use crate::screen_capture::Monitor;
use crate::security::error::SecurityError;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// 没有屏幕：无交互图形会话、SSH 下、没有显示器、显示服务器连不上。
pub(crate) const SCREEN_NO_DISPLAY: &str = "SCREEN_NO_DISPLAY";
/// 有屏幕但系统不让截（macOS 屏幕录制权限）。
pub(crate) const SCREEN_NO_PERMISSION: &str = "SCREEN_NO_PERMISSION";
/// 有屏幕，但本版宿主在这个平台上没有截屏实现。
pub(crate) const SCREEN_UNSUPPORTED: &str = "SCREEN_UNSUPPORTED";
/// 列显示器或取帧的系统调用失败。
pub(crate) const SCREEN_CAPTURE_FAILED: &str = "SCREEN_CAPTURE_FAILED";
/// 错误体 `error.type`。
const SCREEN_ERROR_TYPE: &str = "ScreenCapture";

const NO_DISPLAY_MESSAGE: &str =
    "This machine has no screen to capture (no interactive desktop session or no monitor)";
const NO_PERMISSION_MESSAGE: &str =
    "Screen capture is not permitted on this machine; grant this app screen recording permission";
const UNSUPPORTED_MESSAGE: &str = "Screen capture is not implemented on this platform yet";

#[derive(Deserialize)]
pub(crate) struct ScreenshotRequest {
    thread_id: Option<String>,
    monitor_index: Option<usize>,
}

#[derive(Serialize)]
pub(crate) struct ScreenshotItem {
    monitor_index: usize,
    path: String,
    file_name: String,
    file_size: u64,
}

#[derive(Serialize)]
pub(crate) struct ScreenshotResponse {
    /// 兼容旧客户端：单屏时就是该屏；全屏时指向第 0 个显示器。
    path: String,
    file_name: String,
    file_size: u64,
    /// 实际发现的显示器数量。Agent 由此知道机器不是单屏。
    monitor_count: usize,
    /// `monitor_index` 缺省时包含全部显示器；指定时只含目标显示器。
    screenshots: Vec<ScreenshotItem>,
}

/// 带错误码的截屏错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScreenError {
    pub(crate) status: StatusCode,
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

impl ScreenError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    fn no_display() -> Self {
        Self::new(StatusCode::CONFLICT, SCREEN_NO_DISPLAY, NO_DISPLAY_MESSAGE)
    }

    fn failed(message: String) -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            SCREEN_CAPTURE_FAILED,
            message,
        )
    }

    pub(crate) fn body(&self) -> serde_json::Value {
        serde_json::json!({
            "success": false,
            "code": self.code,
            "message": self.message,
            "error": { "type": SCREEN_ERROR_TYPE, "code": self.code, "message": self.message },
        })
    }
}

/// 路由的错误：截屏专属错误码，或网关统一错误。
pub(crate) enum ScreenshotError {
    Screen(ScreenError),
    Gateway(SecurityError),
}

impl From<ScreenError> for ScreenshotError {
    fn from(error: ScreenError) -> Self {
        Self::Screen(error)
    }
}

impl From<SecurityError> for ScreenshotError {
    fn from(error: SecurityError) -> Self {
        Self::Gateway(error)
    }
}

impl IntoResponse for ScreenshotError {
    fn into_response(self) -> Response {
        match self {
            Self::Screen(error) => (error.status, Json(error.body())).into_response(),
            Self::Gateway(error) => error.into_response(),
        }
    }
}

/// 宿主能力 → 截不了时的错误；能截为 `None`。
pub(crate) fn unavailable(cap: ScreenCap) -> Option<ScreenError> {
    match cap {
        ScreenCap::Available => None,
        ScreenCap::NoDisplay => Some(ScreenError::no_display()),
        ScreenCap::NoPermission => Some(ScreenError::new(
            StatusCode::FORBIDDEN,
            SCREEN_NO_PERMISSION,
            NO_PERMISSION_MESSAGE,
        )),
        ScreenCap::Unsupported => Some(ScreenError::new(
            StatusCode::NOT_IMPLEMENTED,
            SCREEN_UNSUPPORTED,
            UNSUPPORTED_MESSAGE,
        )),
    }
}

/// 列出的显示器 → 数量；0 块算没有屏幕。
pub(crate) fn monitor_count(
    listed: Result<Vec<Monitor>, crate::screen_capture::ScreenCaptureError>,
) -> Result<usize, ScreenError> {
    let monitors = listed.map_err(|e| ScreenError::failed(format!("Screen list failed: {e}")))?;
    for (index, monitor) in monitors.iter().enumerate() {
        tracing::debug!(
            index,
            x = monitor.x,
            y = monitor.y,
            width = monitor.width,
            height = monitor.height,
            scale_factor = monitor.scale_factor,
            primary = monitor.primary,
            "screenshot monitor"
        );
    }
    match monitors.len() {
        0 => Err(ScreenError::no_display()),
        count => Ok(count),
    }
}

/// 截图存到哪。没有 `thread_id` 就没有"这条对话的输入目录"，此时宁可失败：随便挑一个目录落
/// 盘只会再造一张 Agent 读不到的图，而那正是这条路由此前的毛病。
fn save_dir(state: &SecurityState, thread_id: Option<&str>) -> Result<PathBuf, SecurityError> {
    let thread_id = thread_id.filter(|id| !id.is_empty()).ok_or_else(|| {
        SecurityError::Validation("Screenshot requires a thread_id to store the file".into())
    })?;
    Ok(thread_in_dir(&state.conversations_dir(), thread_id))
}

fn task_failed(error: tokio::task::JoinError) -> ScreenshotError {
    SecurityError::SandboxExecution(format!("Screenshot task failed: {error}")).into()
}

/// `POST /secure/screenshot` — 截取屏幕快照。
///
/// `monitor_index` 缺省表示**全部显示器**。旧实现缺省成 0，导致 Agent 永远只看到主屏，并且
/// 连“还有其它屏幕”都不知道；显式传索引时仍只截该屏，供用户要求“只看第二块屏幕”等场景。
pub(crate) async fn screenshot_capture(
    State(state): State<SecurityState>,
    Json(req): Json<ScreenshotRequest>,
) -> Result<Json<ScreenshotResponse>, ScreenshotError> {
    // 先看能力：没有屏幕时不碰显示器 API（纯终端宿主的 user32 / gdi32 延迟加载，不让它们载入）。
    if let Some(error) = unavailable(capabilities::current_async().await.screen_capture) {
        return Err(error.into());
    }
    let listed = tokio::task::spawn_blocking(crate::screen_capture::monitors)
        .await
        .map_err(task_failed)?;
    let monitor_count = monitor_count(listed)?;
    let indices: Vec<usize> = match req.monitor_index {
        Some(index) if index >= monitor_count => {
            return Err(SecurityError::Validation(format!(
                "Monitor {index} not found ({monitor_count} available)"
            ))
            .into());
        }
        Some(index) => vec![index],
        None => (0..monitor_count).collect(),
    };
    let save_dir = save_dir(&state, req.thread_id.as_deref())?;
    let screenshots = tokio::task::spawn_blocking(move || capture_and_save(&indices, &save_dir))
        .await
        .map_err(task_failed)??;
    let first = screenshots
        .first()
        .expect("at least one monitor index was selected");
    Ok(Json(ScreenshotResponse {
        path: first.path.clone(),
        file_name: first.file_name.clone(),
        file_size: first.file_size,
        monitor_count,
        screenshots,
    }))
}

/// 截屏与 JPEG 编码都是 CPU / 系统调用重活，多块高分屏时尤甚，放在阻塞线程池里做。
fn capture_and_save(
    indices: &[usize],
    save_dir: &std::path::Path,
) -> Result<Vec<ScreenshotItem>, ScreenshotError> {
    std::fs::create_dir_all(save_dir).map_err(SecurityError::Io)?;
    // 毫秒 + monitor 序号：同一秒内连续截屏不会覆盖，上下屏也永远不会撞名。
    let timestamp = chrono::Utc::now().format("%Y%m%d-%H%M%S-%3f");
    let mut screenshots = Vec::with_capacity(indices.len());
    for &index in indices {
        let capture = crate::screen_capture::capture(index)
            .map_err(|e| ScreenError::failed(format!("Capture monitor {index} failed: {e}")))?;
        let jpeg = crate::screenshot_encode::encode_jpeg(&image::DynamicImage::ImageRgba8(capture))
            .map_err(SecurityError::SandboxExecution)?;
        let file_name = format!(
            "screenshot-{timestamp}-monitor-{index}.{}",
            crate::screenshot_encode::SCREENSHOT_EXTENSION
        );
        let path = save_dir.join(&file_name);
        std::fs::write(&path, &jpeg).map_err(|e| {
            SecurityError::SandboxExecution(format!("Save monitor {index} failed: {e}"))
        })?;
        screenshots.push(ScreenshotItem {
            monitor_index: index,
            path: path.to_string_lossy().to_string(),
            file_name,
            file_size: jpeg.len() as u64,
        });
    }
    Ok(screenshots)
}

#[cfg(test)]
#[path = "screenshot_tests.rs"]
mod tests;
