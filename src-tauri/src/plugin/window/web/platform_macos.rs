//! macOS 插件网页窗口：记住登录（持久 data store）+ 安全加固（保护清单 §88）。
//!
//! Windows 版见 `platform_win`（独立 WebView2 数据目录 + 关 DevTools / 自动填充、拒权限、证书错误
//! 硬失败、拦子框架导航）。mac 上逐项对应：
//!
//! - **存储**：macOS 14+ 用 `WKWebsiteDataStore dataStoreForIdentifier:`，标识由 Windows 那个数据目录
//!   路径（已按账号 + 插件隔离）哈希出来，稳定且互不相同；macOS 12 / 13 没有这个 API（wry 会静默回落
//!   默认 store、与主窗口共享登录态），维持非持久存储。卸载时勾「同时删除数据」会删掉对应 store。
//! - **DevTools**：`builder.devtools(false)`（跨平台，wry 在 mac 上即不设 `isInspectable`）。
//! - **自动填充**：WKWebView 不向第三方应用提供 Safari 的密码 / 表单自动填充，无需处理。
//! - **权限请求**：wry 的 UIDelegate 对摄像头 / 麦克风请求一律 Grant（宿主有麦克风授权时网页可直接
//!   拿到声音）。这里只给**这一个**网页窗口的 UIDelegate 实例换成派生子类（isa-swizzle，同 KVO 的
//!   做法），把该回调改成 Deny；wry 的其它回调（弹窗、文件选择）不受影响，其它 WebView 也不受影响。
//! - **证书错误**：wry 的导航代理没实现 `didReceiveAuthenticationChallenge:`，WebKit 默认对无效证书
//!   直接失败，与 Windows 的硬失败一致（只是没有标题提示）。
//! - **子框架导航**：WKWebView 的 `decidePolicyForNavigationAction` 对 iframe 也触发 `on_navigation`，
//!   由 builder 里按子框架规则（放行 about:srcdoc）一并判定。

use std::path::Path;

use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
use objc2::{msg_send, sel};
use tauri::webview::WebviewBuilder;

/// 支持 `dataStoreForIdentifier:` / `removeDataStoreForIdentifier:` 的最低 Darwin 主版本（macOS 14）。
const MIN_DARWIN_FOR_CUSTOM_STORE: u32 = 23;
/// 标识哈希的命名空间：换算法时改版本号，旧 store 会被当成另一个（等于登录态清空）。
const STORE_ID_NAMESPACE: &[u8] = b"stabledge.plugin-web-store.v1\0";
/// `WKPermissionDecisionDeny`。
const PERMISSION_DENY: isize = 2;
/// 派生 UIDelegate 子类名的前缀（后接 wry 原类名）。
const DENY_CAPTURE_CLASS_PREFIX: &str = "StablEdgePluginWebUIDelegate_";

fn custom_store_available(darwin_major: Option<u32>) -> bool {
    darwin_major.is_some_and(|v| v >= MIN_DARWIN_FOR_CUSTOM_STORE)
}

/// 由按账号 + 插件隔离的数据目录路径哈希出稳定的 16 字节 store 标识（按 RFC 4122 v4 置位，非全零）。
pub(super) fn store_id_for(data_dir: &Path) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    use std::os::unix::ffi::OsStrExt;

    let mut hasher = Sha256::new();
    hasher.update(STORE_ID_NAMESPACE);
    hasher.update(data_dir.as_os_str().as_bytes());
    let digest = hasher.finalize();
    let mut id = [0u8; 16];
    id.copy_from_slice(&digest[..16]);
    id[6] = (id[6] & 0x0f) | 0x40;
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

/// 网页窗口的网站数据存储：macOS 14+ 持久（按插件隔离），更旧的系统非持久。
pub(super) fn platform_storage(
    builder: WebviewBuilder<tauri::Wry>,
    data_dir: &Path,
) -> WebviewBuilder<tauri::Wry> {
    if custom_store_available(crate::macos_version::darwin_major()) {
        builder.data_store_identifier(store_id_for(data_dir))
    } else {
        builder.incognito(true)
    }
}

/// 卸载时「同时删除数据」：删掉该插件网页窗口的持久 store（macOS 14+；更旧的系统本就不持久）。
/// 异步执行、只记日志：store 仍被未释放的 WKWebView 占用时 WebKit 会报错，不影响卸载结果。
pub(crate) fn forget_store(data_dir: &Path) {
    if !custom_store_available(crate::macos_version::darwin_major()) {
        return;
    }
    let Ok(app) = crate::host::gui::app_handle() else {
        return;
    };
    let id = store_id_for(data_dir);
    tauri::async_runtime::spawn(async move {
        if let Err(error) = app.remove_data_store(id).await {
            tracing::warn!(%error, "remove plugin web data store failed");
        }
    });
}

/// 加固后再离开 about:blank。加固失败按 Windows 同样的口径关窗（不带着 wry 的默认授权打开外部网页）。
pub(super) fn harden(
    child: &tauri::Webview,
    then: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    let parent = child.window();
    child.with_webview(move |platform| {
        // SAFETY: with_webview 的闭包在主线程执行，`platform.inner()` 是这个子 WebView 存活的 WKWebView*。
        let installed = unsafe { deny_media_capture(platform.inner().cast()) };
        match installed {
            Ok(()) => then(),
            Err(error) => {
                tracing::warn!(%error, "harden plugin web view failed; closing");
                let _ = parent.destroy();
            }
        }
    })
}

/// 摄像头 / 麦克风请求一律拒绝（替换 wry 的 Grant）。
extern "C-unwind" fn deny_media_capture_request(
    _this: &AnyObject,
    _cmd: Sel,
    _webview: *mut AnyObject,
    _origin: *mut AnyObject,
    _frame: *mut AnyObject,
    _capture_type: isize,
    decision_handler: *mut block2::Block<dyn Fn(isize)>,
) {
    // SAFETY: WebKit 传入的 decisionHandler 在回调期间有效；参数是 NSInteger 的 WKPermissionDecision。
    if let Some(handler) = unsafe { decision_handler.as_ref() } {
        handler.call((PERMISSION_DENY,));
    }
}

fn media_capture_selector() -> Sel {
    sel!(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:)
}

/// 取（必要时注册）`original` 的派生子类，只覆盖媒体权限回调。只在主线程调用，不存在并发注册。
fn deny_capture_subclass(original: &'static AnyClass) -> Result<&'static AnyClass, String> {
    let name = format!(
        "{DENY_CAPTURE_CLASS_PREFIX}{}",
        original.name().to_string_lossy()
    );
    let name = std::ffi::CString::new(name).map_err(|error| error.to_string())?;
    if let Some(existing) = AnyClass::get(&name) {
        return Ok(existing);
    }
    let mut builder = ClassBuilder::new(&name, original)
        .ok_or_else(|| "register UIDelegate subclass failed".to_string())?;
    // SAFETY: 签名与 WKUIDelegate 的
    // `webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:` 一致：
    // 对象参数按 id 传、WKMediaCaptureType 为 NSInteger、decisionHandler 为 `void (^)(WKPermissionDecision)`。
    unsafe {
        builder.add_method(
            media_capture_selector(),
            deny_media_capture_request as extern "C-unwind" fn(_, _, _, _, _, _, _),
        );
    }
    Ok(builder.register())
}

/// # Safety
/// 只能在主线程调用；`raw` 为空或指向存活的 `WKWebView`。
unsafe fn deny_media_capture(raw: *mut AnyObject) -> Result<(), String> {
    let Some(webview) = (unsafe { raw.as_ref() }) else {
        return Err("WKWebView unavailable".into());
    };
    // SAFETY: `UIDelegate` 是 WKWebView 的只读属性，返回 id<WKUIDelegate>（可为 nil）。
    let delegate: *mut AnyObject = unsafe { msg_send![webview, UIDelegate] };
    let Some(delegate_ref) = (unsafe { delegate.as_ref() }) else {
        return Err("UIDelegate missing".into());
    };
    let original = delegate_ref.class();
    if original
        .name()
        .to_string_lossy()
        .starts_with(DENY_CAPTURE_CLASS_PREFIX)
    {
        return Ok(());
    }
    // 只有原类实现了该回调（wry 的实现是 Grant）时才需要替换；没有实现时 WebKit 默认就不授予。
    if !original.responds_to(media_capture_selector()) {
        return Ok(());
    }
    let subclass = deny_capture_subclass(original)?;
    // SAFETY: 子类派生自对象的当前类、不加实例变量，内存布局与原类一致（与 KVO 的 isa-swizzle 相同）；
    // WebKit 每次回调时按选择子重新查表，因而会走到子类的实现。
    unsafe {
        objc2::ffi::object_setClass(delegate, subclass);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_id_is_stable_distinct_and_never_nil() {
        let a = store_id_for(Path::new("/u/1/plugindata/com.example.a/web"));
        let b = store_id_for(Path::new("/u/1/plugindata/com.example.b/web"));
        let other_account = store_id_for(Path::new("/u/2/plugindata/com.example.a/web"));
        assert_eq!(
            a,
            store_id_for(Path::new("/u/1/plugindata/com.example.a/web"))
        );
        assert_ne!(a, b);
        assert_ne!(a, other_account);
        assert_ne!(a, [0u8; 16]);
        assert_eq!(a[6] >> 4, 4);
        assert_eq!(a[8] & 0xc0, 0x80);
    }

    #[test]
    fn custom_store_needs_macos_14() {
        assert!(!custom_store_available(None));
        assert!(!custom_store_available(Some(22)));
        assert!(custom_store_available(Some(23)));
        assert!(custom_store_available(Some(25)));
    }
}
