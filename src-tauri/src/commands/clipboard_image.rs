//! 把 PNG 写进系统剪贴板（mac 分支专属，保护清单 §61：右键「复制图片」）。
//!
//! 应用里的 WKWebView 调 `navigator.clipboard.write`（`ClipboardItem`）一律被拒
//! （`NotAllowedError`）：手势内同步发出、Promise 形式都一样，剪贴板计数期间也没变；同样的写法在
//! 独立的 WKWebView 里正常，网页侧根因没查清。所以 macOS 上改由宿主经 `NSPasteboard` 写入：
//! 前端照旧把图转成 PNG，base64 交过来，这里只放 PNG（TIFF 等格式由系统按需转换）。
//!
//! 非 macOS 照常注册（命令表各平台一致），调用返回 `CLIPBOARD_IMAGE_UNSUPPORTED`；前端只在 macOS 调用。
//! 只写剪贴板、不碰账号数据，不带 `AccountScopeToken`（登记见 `scope-token-exemptions.json`）。

use base64::Engine;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::media::codes::MEDIA_WRITE_IMAGE_MAX_BYTES;

const CLIPBOARD_IMAGE_FAILED: &str = "CLIPBOARD_IMAGE_FAILED";
#[cfg(not(target_os = "macos"))]
const CLIPBOARD_IMAGE_UNSUPPORTED: &str = "CLIPBOARD_IMAGE_UNSUPPORTED";
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

fn failed(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::internal(CLIPBOARD_IMAGE_FAILED, error)
}

/// 解出 PNG 字节：超过上限、base64 非法、不是 PNG 都按参数错误拒绝。
fn decode_png(base64_png: &str) -> CommandResult<Vec<u8>> {
    let body = base64_png.trim();
    if body.len() / 4 * 3 > MEDIA_WRITE_IMAGE_MAX_BYTES {
        return Err(SerializableError::validation(
            "clipboard_write_image.base64Png: 图片过大",
        ));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(body)
        .map_err(|e| {
            SerializableError::validation(format!("clipboard_write_image.base64Png: {e}"))
        })?;
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err(SerializableError::validation(
            "clipboard_write_image.base64Png: 不是 PNG",
        ));
    }
    Ok(bytes)
}

/// 把一张 PNG（base64 正文，不带 `data:` 前缀）写进系统剪贴板，替换原有内容。
#[tauri::command]
#[specta::specta]
pub async fn clipboard_write_image(base64_png: String) -> CommandResult<()> {
    let bytes = decode_png(&base64_png)?;
    tauri::async_runtime::spawn_blocking(move || write_png(&bytes))
        .await
        .map_err(failed)?
}

#[cfg(target_os = "macos")]
fn write_png(bytes: &[u8]) -> CommandResult<()> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
    use objc2_foundation::{NSArray, NSData};

    let data = NSData::with_bytes(bytes);
    let pasteboard = NSPasteboard::generalPasteboard();
    // SAFETY: `NSPasteboardTypePNG` 是 AppKit 导出的常量字符串，进程存活期间有效。
    let png_type = unsafe { NSPasteboardTypePNG };
    let types = NSArray::from_slice(&[png_type]);
    // SAFETY: owner 传 None（不做延迟提供），types 是合法的 NSPasteboardType 数组。
    unsafe { pasteboard.declareTypes_owner(&types, None) };
    if pasteboard.setData_forType(Some(&data), png_type) {
        Ok(())
    } else {
        Err(failed("NSPasteboard setData:forType: returned NO"))
    }
}

#[cfg(not(target_os = "macos"))]
fn write_png(_bytes: &[u8]) -> CommandResult<()> {
    Err(SerializableError::new(
        CLIPBOARD_IMAGE_UNSUPPORTED,
        "clipboard_write_image is only implemented on macOS",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn accepts_png_payload() {
        let mut png = PNG_SIGNATURE.to_vec();
        png.extend_from_slice(b"rest");
        assert_eq!(decode_png(&format!(" {} ", b64(&png))).unwrap(), png);
    }

    #[test]
    fn rejects_non_png_and_bad_base64() {
        assert!(decode_png(&b64(b"\xff\xd8\xff jpeg")).is_err());
        assert!(decode_png("not base64!").is_err());
    }
}
