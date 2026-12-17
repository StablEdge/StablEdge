//! `html_annotation_*` 域：HTML 预览注释的元素截图（0.4.5 §2.28）。
//!
//! 预览 iframe 与主界面同处一个 WebView，所以直接对**调用方 WebView** 做原生快照
//! （Windows：WebView2 `CapturePreview`），再按前端给的视口坐标裁切，存进
//! `{thread_id}/in/` 当作对话输入附件。不抓桌面，不受遮挡影响。

use crate::agent_browser::capture::capture_png_async;
use crate::agent_browser::{validate_thread_id, AgentBrowserError};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::chat_attachment::store_in_bytes;
use crate::commands::file_manager::AttachmentRecord;
use crate::html_annotation::crop::{self, CropError, CssRegion};
use crate::html_annotation::{
    HTML_ANNOTATION_CAPTURE_FAILED, HTML_ANNOTATION_CAPTURE_TOO_LARGE,
    HTML_ANNOTATION_CAPTURE_UNSUPPORTED, HTML_ANNOTATION_INVALID_REGION,
};
use crate::state::{AccountScopeToken, AppState};
use serde::Deserialize;
use specta::Type;
use tauri::State;

/// 截图文件名前缀；后接本地时分秒与毫秒，避免同一秒内多张重名。
const SHOT_FILE_PREFIX: &str = "html-annot-";

/// 截图请求：注释元素在主窗口视口里的位置（CSS 像素）与当前视口宽度。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HtmlAnnotationCaptureRequest {
    pub thread_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// 主窗口 `window.innerWidth`，用来换算快照的设备像素比。
    pub viewport_width: f64,
    /// JPEG 质量；缺省 82，夹到 30～95。超限重试时前端传更低的值。
    pub quality: Option<u8>,
}

/// 截取 HTML 预览里被注释元素的画面，存成对话输入附件。
///
/// 错误码：非 Windows → `HTML_ANNOTATION_CAPTURE_UNSUPPORTED`；超过单张上限 →
/// `HTML_ANNOTATION_CAPTURE_TOO_LARGE`；区域 / thread_id 不合法 →
/// `HTML_ANNOTATION_INVALID_REGION`；其余 → `HTML_ANNOTATION_CAPTURE_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn html_annotation_capture(
    webview: tauri::Webview,
    state: State<'_, AppState>,
    request: HtmlAnnotationCaptureRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<AttachmentRecord> {
    const OP: &str = "html_annotation_capture";
    validate_thread_id(&request.thread_id)
        .map_err(|message| SerializableError::new(HTML_ANNOTATION_INVALID_REGION, message))?;
    let region = CssRegion {
        x: request.x,
        y: request.y,
        width: request.width,
        height: request.height,
        viewport_width: request.viewport_width,
    };
    let quality = crop::effective_quality(request.quality);
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let png = capture_png_async(webview).await.map_err(capture_error)?;
    let conversations_dir = state.conversations_dir();
    let thread_id = request.thread_id;
    tokio::task::spawn_blocking(move || {
        let jpeg = crop::crop_to_jpeg(&png, region, quality).map_err(crop_error)?;
        let name = format!(
            "{SHOT_FILE_PREFIX}{}.jpg",
            chrono::Local::now().format("%H%M%S%3f")
        );
        store_in_bytes(&conversations_dir, &thread_id, &jpeg, &name, OP)
    })
    .await
    .map_err(|error| SerializableError::new(HTML_ANNOTATION_CAPTURE_FAILED, error.to_string()))?
}

fn capture_error(error: AgentBrowserError) -> SerializableError {
    match error {
        AgentBrowserError::Unsupported(message) => {
            SerializableError::new(HTML_ANNOTATION_CAPTURE_UNSUPPORTED, message)
        }
        AgentBrowserError::Timeout(_) => {
            SerializableError::retryable(HTML_ANNOTATION_CAPTURE_FAILED, error.to_string())
        }
        other => SerializableError::new(HTML_ANNOTATION_CAPTURE_FAILED, other.to_string()),
    }
}

fn crop_error(error: CropError) -> SerializableError {
    match error {
        CropError::InvalidRegion(reason) => {
            SerializableError::new(HTML_ANNOTATION_INVALID_REGION, reason)
        }
        CropError::TooLarge { actual } => SerializableError::new(
            HTML_ANNOTATION_CAPTURE_TOO_LARGE,
            format!("encoded screenshot is {actual} bytes"),
        ),
        CropError::Decode(message) | CropError::Encode(message) => {
            SerializableError::new(HTML_ANNOTATION_CAPTURE_FAILED, message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_capture_maps_to_unsupported_code() {
        let error = capture_error(AgentBrowserError::Unsupported("mac".to_string()));
        assert_eq!(error.code, HTML_ANNOTATION_CAPTURE_UNSUPPORTED);
        assert!(!error.retryable);
    }

    #[test]
    fn capture_timeout_is_retryable_failure() {
        let error = capture_error(AgentBrowserError::Timeout(20));
        assert_eq!(error.code, HTML_ANNOTATION_CAPTURE_FAILED);
        assert!(error.retryable);
    }

    #[test]
    fn crop_errors_map_to_stable_codes() {
        assert_eq!(
            crop_error(CropError::TooLarge { actual: 1 }).code,
            HTML_ANNOTATION_CAPTURE_TOO_LARGE
        );
        assert_eq!(
            crop_error(CropError::InvalidRegion("x")).code,
            HTML_ANNOTATION_INVALID_REGION
        );
        assert_eq!(
            crop_error(CropError::Decode("bad".to_string())).code,
            HTML_ANNOTATION_CAPTURE_FAILED
        );
    }

    #[test]
    fn request_deserializes_camel_case_with_optional_quality() {
        let request: HtmlAnnotationCaptureRequest = serde_json::from_str(
            r#"{"threadId":"t-1","x":1,"y":2,"width":3,"height":4,"viewportWidth":800}"#,
        )
        .unwrap();
        assert_eq!(request.thread_id, "t-1");
        assert_eq!(request.quality, None);
        assert_eq!(request.viewport_width, 800.0);
    }
}
