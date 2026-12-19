//! macOS：系统剪贴板的「文件列表」读写（mac 分支专属，保护清单 §78）。
//!
//! Windows 走 CF_HDROP（`fs_local_ops` 里的 `SetFileDropList` / `DragQueryFileW`）；mac 上
//! 对应物是 `NSPasteboard` 里的 file URL：Finder「拷贝」文件后剪贴板里放的就是一组
//! `public.file-url`，粘贴到 Finder / 邮件 / 微信即为文件本身。
//!
//! 读取侧（清单 §79）：访达里复制的文件在对话框 ⌘V 时，WebView 给的 `File` 不带路径，
//! 前端照 Windows 同一条命令（`fs_clipboard_file_paths`）问宿主要路径。
//!
//! `NSPasteboard` 可以在后台线程使用（同 `commands::clipboard_image`、截图覆盖层），这里不派发主线程。

use std::path::{Path, PathBuf};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, ProtocolObject};
use objc2::ClassType;
use objc2_app_kit::{NSPasteboard, NSPasteboardURLReadingFileURLsOnlyKey, NSPasteboardWriting};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};

/// 清空剪贴板，写入这些文件 / 目录的 file URL（Finder「拷贝」同款格式）。
pub(super) fn write_file_urls(paths: &[&Path]) -> std::io::Result<()> {
    if paths.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "no path to copy",
        ));
    }
    let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = paths
        .iter()
        .map(|path| {
            let ns_path = NSString::from_str(&path.to_string_lossy());
            // 目录显式标成 isDirectory，生成的 URL 带结尾 `/`，Finder 粘贴时按文件夹处理。
            let url = NSURL::fileURLWithPath_isDirectory(&ns_path, path.is_dir());
            ProtocolObject::from_retained(url)
        })
        .collect();
    let array = NSArray::from_retained_slice(&objects);
    let pasteboard = NSPasteboard::generalPasteboard();
    // writeObjects: 之前必须先 clearContents，否则追加到上一次的内容里。
    pasteboard.clearContents();
    if pasteboard.writeObjects(&array) {
        Ok(())
    } else {
        Err(std::io::Error::other(
            "NSPasteboard writeObjects: returned NO",
        ))
    }
}

/// 读取剪贴板里的本地文件 / 文件夹路径（访达「拷贝」后的 file URL）。
/// 剪贴板里没有 file URL 时返回空 Vec；网页链接等非文件 URL 由 `FileURLsOnly` 选项滤掉。
pub(super) fn read_file_paths() -> std::io::Result<Vec<PathBuf>> {
    let pasteboard = NSPasteboard::generalPasteboard();
    let classes: Retained<NSArray<AnyClass>> = NSArray::from_slice(&[NSURL::class()]);
    // SAFETY: AppKit 导出的常量字符串，进程存活期间有效。
    let file_urls_only = unsafe { NSPasteboardURLReadingFileURLsOnlyKey };
    let yes = NSNumber::new_bool(true);
    let yes_object: &AnyObject = &yes;
    let options: Retained<NSDictionary<NSString, AnyObject>> =
        NSDictionary::from_slices(&[file_urls_only], &[yes_object]);
    // SAFETY: class_array 只含 NSURL（遵循 NSPasteboardReading）；options 的键是 AppKit 定义的
    // 读取选项键、值为 NSNumber(BOOL)，与文档要求的类型一致。
    let Some(objects) =
        (unsafe { pasteboard.readObjectsForClasses_options(&classes, Some(&options)) })
    else {
        return Ok(Vec::new());
    };
    Ok(objects
        .iter()
        .filter_map(|object| object.downcast::<NSURL>().ok())
        .filter(|url| url.isFileURL())
        .filter_map(|url| url.path())
        .map(|path| PathBuf::from(path.to_string()))
        .collect())
}
