//! macOS：系统应用身份与图标的 AppKit 实现（[`super::system_app`] 的平台层）。
//!
//! 都在 `spawn_blocking` 线程上调用：`NSWorkspace` / `NSImage` / `NSBitmapImageRep` 不是
//! MainThreadOnly 类，可以在后台线程使用；后台线程没有 runloop 的自动释放池，所以每个入口都包一层
//! `autoreleasepool`。

use std::path::{Path, PathBuf};

use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey, NSWorkspace,
};
use objc2_foundation::{NSBundle, NSDictionary, NSPoint, NSRect, NSSize, NSString, NSURL};

/// 用来查询 `https` 处理程序的探测地址（只查关联，不会打开）。
const HTTPS_PROBE_URL: &str = "https://example.com";
/// 菜单里图标按 16~32pt 显示；按 2x 屏取 64px 位图，系统挑最合适的那一档。
const ICON_POINTS: f64 = 32.0;
const ICON_PIXELS: f64 = 64.0;

/// `https` 的默认处理程序（默认浏览器）的 `.app` 路径。
pub(super) fn default_browser_app() -> Option<PathBuf> {
    autoreleasepool(|_| {
        let probe = NSURL::URLWithString(&NSString::from_str(HTTPS_PROBE_URL))?;
        let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&probe)?;
        let path = PathBuf::from(app.path()?.to_string());
        path.exists().then_some(path)
    })
}

/// `.app` 包的 bundle identifier；不是包或读不到时为 `None`。
pub(super) fn bundle_identifier(app: &Path) -> Option<String> {
    autoreleasepool(|_| {
        let path = NSString::from_str(&app.to_string_lossy());
        let bundle = NSBundle::bundleWithPath(&path)?;
        Some(bundle.bundleIdentifier()?.to_string())
    })
}

/// 路径在 Finder 里的图标（`.app` 包即应用图标）→ PNG 字节。
///
/// 外部编辑器探测到的是包内命令行入口（`…/Cursor.app/Contents/Resources/app/bin/cursor`），
/// 它自己只有通用「可执行文件」图标，所以位于 `.app/Contents/` 里的路径改取整个包的图标。
pub(super) fn icon_png(path: &Path) -> Option<Vec<u8>> {
    let target = enclosing_app_bundle(path).unwrap_or(path);
    autoreleasepool(|_| {
        let full_path = NSString::from_str(&target.to_string_lossy());
        let image = NSWorkspace::sharedWorkspace().iconForFile(&full_path);
        image.setSize(NSSize::new(ICON_POINTS, ICON_POINTS));
        let mut rect = NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(ICON_PIXELS, ICON_PIXELS),
        );
        // SAFETY: rect 是栈上有效的 NSRect，调用期间存活；context / hints 传 nil 是文档允许的。
        let cg_image =
            unsafe { image.CGImageForProposedRect_context_hints(&mut rect, None, None) }?;
        let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg_image);
        let properties = NSDictionary::<NSBitmapImageRepPropertyKey, AnyObject>::dictionary();
        // SAFETY: properties 是键类型正确的空字典。
        let png = unsafe {
            bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties)
        }?;
        let bytes = png.to_vec();
        (!bytes.is_empty()).then_some(bytes)
    })
}

/// `…/X.app/Contents/…` 里的路径 → `…/X.app`；其它路径（含 `.app` 包本身）返回 `None`。
fn enclosing_app_bundle(path: &Path) -> Option<&Path> {
    path.ancestors().skip(1).find(|dir| {
        dir.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
    })
}

#[cfg(test)]
mod tests {
    use super::enclosing_app_bundle;
    use std::path::Path;

    #[test]
    fn bundle_internal_paths_map_to_enclosing_app() {
        assert_eq!(
            enclosing_app_bundle(Path::new(
                "/Applications/Cursor.app/Contents/Resources/app/bin/cursor"
            )),
            Some(Path::new("/Applications/Cursor.app"))
        );
        assert_eq!(
            enclosing_app_bundle(Path::new("/Applications/Safari.app")),
            None
        );
        assert_eq!(enclosing_app_bundle(Path::new("/Users/me/notes.txt")), None);
    }
}
