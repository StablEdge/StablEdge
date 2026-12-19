//! 系统剪贴板：提交时放 PNG（和 Windows 版一样，截图同时进剪贴板），按 C 时放颜色文字。
//! `NSPasteboard` 可以在后台线程用（同 `commands::clipboard_image`）。

use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeString};
use objc2_foundation::{NSArray, NSData, NSString};

/// 清空剪贴板，只放一张 PNG。
pub(super) fn write_png(png: &[u8]) -> Result<(), String> {
    let data = NSData::with_bytes(png);
    let pasteboard = NSPasteboard::generalPasteboard();
    // SAFETY: AppKit 导出的常量字符串，进程存活期间有效。
    let png_type = unsafe { NSPasteboardTypePNG };
    // SAFETY: owner 传 None（不做延迟提供），types 是合法的类型数组。
    unsafe { pasteboard.declareTypes_owner(&NSArray::from_slice(&[png_type]), None) };
    if pasteboard.setData_forType(Some(&data), png_type) {
        Ok(())
    } else {
        Err("NSPasteboard setData:forType: returned NO".to_owned())
    }
}

/// 清空剪贴板，只放一段文字。
pub(super) fn write_text(text: &str) -> Result<(), String> {
    let pasteboard = NSPasteboard::generalPasteboard();
    // SAFETY: 同上。
    let string_type = unsafe { NSPasteboardTypeString };
    // SAFETY: 同上。
    unsafe { pasteboard.declareTypes_owner(&NSArray::from_slice(&[string_type]), None) };
    if pasteboard.setString_forType(&NSString::from_str(text), string_type) {
        Ok(())
    } else {
        Err("NSPasteboard setString:forType: returned NO".to_owned())
    }
}
