//! 插件截图落成对话附件（命令从 `workspace.rs` 拆出）。
//!
//! Agent 的 `capture_view` 与插件自己的 `agent.trigger` 截图都经这里写盘。长边上限取清单里
//! Provider 声明的 `max_long_edge` 与宿主硬上限 [`HOST_CAPTURE_MAX_LONG_EDGE`] 中较小的那个；
//! 超出的等比缩小后再写，不拒绝。没超的原样写，不重新编码。
//!
//! 先写同目录的临时文件再改名：`capture_view` 路由靠「文件出现」判断截图完成，直接写正式名会让它
//! 看到写了一半的文件。
//!
//! 三层时限的顺序：前端待领请求有效期 8s（`usePluginWorkspaceAgentEvents.ts`，余下 2s 留给这里缩放
//! 写盘）< 宿主路由等文件 10s（`routes/plugin_workspace/capture_view.rs`）< Sidecar HTTP 超时 15s
//! （`security_proxy/plugin.py` 的 `PLUGIN_WORKSPACE_CAPTURE_TIMEOUT_SECONDS`）。

use std::io::Cursor;

use image::imageops::FilterType;
use image::io::Reader as ImageReader;
use image::{ImageError, ImageFormat, ImageOutputFormat};
#[cfg(feature = "gui")]
use tauri::State;

use super::workspace_error::workspace_error;
use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::generated_workspace_protocol::errors::PLUGIN_CAPTURE_FAILED;
use crate::plugin::workspace::{
    PluginWorkspaceCaptureAttachment, PluginWorkspaceCaptureAttachmentRequest,
};
use crate::state::AppState;

/// 宿主对插件截图长边的硬上限（像素）。主流多模态模型单张图的常见上限，再大也会被模型侧压缩，
/// 只白占上下文。
const HOST_CAPTURE_MAX_LONG_EDGE: u32 = 2048;
/// 缩小用的滤波：截图多是界面和文字，Catmull-Rom 比 Triangle 清楚、比 Lanczos3 快。
const CAPTURE_RESIZE_FILTER: FilterType = FilterType::CatmullRom;
const CAPTURE_MEDIA_TYPE: &str = "image/png";
const MAX_CAPTURE_THREAD_ID_BYTES: usize = 128;
const MAX_CAPTURE_PROVIDER_ID_BYTES: usize = 48;
/// 写盘用的临时文件后缀；不以 `.png` 结尾，写完改名前不会被当成截图。
const CAPTURE_TEMP_SUFFIX: &str = ".part";

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_capture_attachment(
    state: State<'_, AppState>,
    request: PluginWorkspaceCaptureAttachmentRequest,
) -> CommandResult<PluginWorkspaceCaptureAttachment> {
    if !is_safe_capture_id(&request.thread_id, MAX_CAPTURE_THREAD_ID_BYTES) {
        return Err(SerializableError::validation("invalid capture thread_id"));
    }
    let declared_long_edge = state
        .plugin_workspace
        .validate_capture_provider(&request.instance_id, &request.provider_id)
        .map_err(workspace_error)?;
    let (media_type, bytes) = state
        .plugin_workspace
        .blob_bytes_for_instance(&request.instance_id, &request.blob_id)
        .map_err(workspace_error)?;
    if media_type != CAPTURE_MEDIA_TYPE {
        return Err(SerializableError::validation(
            "capture provider must produce image/png",
        ));
    }
    if !is_safe_capture_id(&request.provider_id, MAX_CAPTURE_PROVIDER_ID_BYTES) {
        return Err(SerializableError::validation("invalid capture provider_id"));
    }
    // 解码、缩放、编码都吃 CPU，别占着异步运行时的工作线程。
    let bytes =
        crate::runtime::spawn_blocking(move || fit_capture_long_edge(bytes, declared_long_edge))
            .await
            .map_err(|_| SerializableError::retryable(PLUGIN_CAPTURE_FAILED, "截图缩放失败"))??;
    let capture_id = request
        .request_id
        .as_deref()
        .filter(|value| uuid::Uuid::parse_str(value).is_ok())
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let name = format!("plugin-capture-{capture_id}.png");
    let dir = crate::commands::file_manager::manifest::thread_in_dir(
        &state.conversations_dir(),
        &request.thread_id,
    );
    std::fs::create_dir_all(&dir)
        .map_err(|_| SerializableError::retryable(PLUGIN_CAPTURE_FAILED, "截图目录创建失败"))?;
    let path = dir.join(&name);
    write_then_rename(&path, &bytes)
        .map_err(|_| SerializableError::retryable(PLUGIN_CAPTURE_FAILED, "截图写入失败"))?;
    Ok(PluginWorkspaceCaptureAttachment {
        path: path.to_string_lossy().into_owned(),
        name,
        mime_type: media_type,
    })
}

/// 写到 `<path>.part` 再改名成 `path`；改名失败时顺手清掉自己写的临时文件。
fn write_then_rename(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(CAPTURE_TEMP_SUFFIX);
    let temp = std::path::PathBuf::from(temp);
    std::fs::write(&temp, bytes)?;
    std::fs::rename(&temp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
    })
}

/// 非空、不超长，且只含 ASCII 字母数字与 `-`、`_`（会拼进文件路径）。
fn is_safe_capture_id(value: &str, max_bytes: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_bytes
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// 实际长边上限：Provider 声明的 `max_long_edge` 与宿主硬上限取小。
fn capture_long_edge_limit(declared: u32) -> u32 {
    declared.min(HOST_CAPTURE_MAX_LONG_EDGE)
}

/// 长边超过上限时等比缩小并重新编码为 PNG；没超的原样返回。
fn fit_capture_long_edge(
    bytes: Vec<u8>,
    declared_long_edge: u32,
) -> Result<Vec<u8>, SerializableError> {
    let limit = capture_long_edge_limit(declared_long_edge);
    let (width, height) = png_reader(&bytes)
        .into_dimensions()
        .map_err(|_| undecodable_capture())?;
    if width.max(height) <= limit {
        return Ok(bytes);
    }
    let image = png_reader(&bytes).decode().map_err(decode_error)?;
    let (new_width, new_height) = scaled_dimensions(width, height, limit);
    let mut out = Vec::new();
    image
        .resize_exact(new_width, new_height, CAPTURE_RESIZE_FILTER)
        .write_to(&mut Cursor::new(&mut out), ImageOutputFormat::Png)
        .map_err(|_| SerializableError::retryable(PLUGIN_CAPTURE_FAILED, "截图缩放失败"))?;
    Ok(out)
}

/// 等比缩到长边正好是 `limit`，短边四舍五入且至少 1 像素。调用方保证长边大于 `limit`。
fn scaled_dimensions(width: u32, height: u32, limit: u32) -> (u32, u32) {
    let long = u64::from(width.max(height));
    let scale = |side: u32| {
        let scaled = (u64::from(side) * u64::from(limit) + long / 2) / long;
        u32::try_from(scaled.max(1)).unwrap_or(limit)
    };
    (scale(width), scale(height))
}

/// 按 PNG 读。默认 `Limits`（单张解码最多 512 MiB）兜住插件给的超大尺寸图。
fn png_reader(bytes: &[u8]) -> ImageReader<Cursor<&[u8]>> {
    ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png)
}

fn undecodable_capture() -> SerializableError {
    SerializableError::validation("capture provider produced an undecodable png")
}

/// 解码失败分两种：像素总量超过解码内存上限（图本身是好的，只是太大）单独成文，其余按解不开。
fn decode_error(error: ImageError) -> SerializableError {
    match error {
        ImageError::Limits(_) => SerializableError::validation(
            "capture png is too large to decode; scale it to the declared max_long_edge first",
        ),
        _ => undecodable_capture(),
    }
}

#[cfg(test)]
#[path = "workspace_capture_tests.rs"]
mod tests;
