//! Linux：清内嵌网页标签（WebKitGTK）那份网站数据。
//!
//! 内嵌网页标签和主窗口不共用数据：tauri-runtime-wry 按 `data_directory` 给每个目录建一个
//! `WebContext`（`lib.rs` 4593–4624 行，键是 `Option<PathBuf>`），wry 给有目录的那个配一个以该目录
//! 为根的 `WebsiteDataManager`（`webkitgtk/web_context.rs` 33–52 行）。网页标签经
//! `with_browser_profile` 绑的是账号下的默认身份目录（`browser_identities/default`），主窗口没设
//! `dataDirectory`（`tauri.conf.json`），用的是键为 `None` 的那个默认 `WebContext`。所以这里只要拿到
//! 默认身份目录那个 `WebContext` 的数据管理器来清，碰不到主窗口自己的 localStorage。
//!
//! 拿法和 Windows 一样：建一个绑同一目录的隐藏临时视图（同目录拿到的是同一个 `WebContext`），在它
//! 身上取数据管理器清，清完关掉。清的调用在 GTK 主线程上发（经 `with_webview`），结果由回调送回，
//! 这边最多等 [`CLEAR_TIMEOUT`]，等的是命令所在的异步线程，不是 GTK 主线程。
//!
//! 隐藏视图经 `child_webview::add_hidden_child` 建：不抢键盘焦点、建好就藏、不进网页标签用的叠放
//! 容器，所以清缓存不会让主界面视图重挂、不会挤占主界面，清完键盘仍在主界面上。不另建一个指向同一
//! 目录的数据管理器去清：那是另一个对象，开过网页标签的话原来那个上下文还活着、Cookie 在它内存里。
//!
//! 默认身份目录还不存在（从没在内嵌标签里打开过网页）就什么都不做，不为这个去建目录和视图。
//! 别的身份目录不清，和 Windows 一样。已经开着的标签不替用户刷新，也和 Windows 一样。

use super::plan::{self, EmbeddedDataClass};
use super::{create_clearing_webview, BrowserDataClearKinds, CLEAR_TIMEOUT};
use crate::commands::browser_profile::default_profile_dir;
use crate::state::AppState;
use gtk::glib;
use tauri::AppHandle;
use tokio::sync::oneshot;
use webkit2gtk::{WebViewExt, WebsiteDataManagerExtManual, WebsiteDataTypes};

const LOG_TARGET: &str = "stabledge::browser_data_clear";
/// `webkit_website_data_manager_clear` 的 `timespan` 给 0 表示不论什么时候存的都清。
const ALL_TIME: glib::TimeSpan = glib::TimeSpan(0);

const NO_DATA_MANAGER: &str = "the clearing webview has no website data manager";
const CALLBACK_DROPPED: &str = "the clear callback was dropped without a result";
const TIMED_OUT: &str = "clearing the embedded browser data timed out";

/// 清默认身份目录那份网站数据；勾了哪几类清哪几类。
pub(super) async fn clear_embedded_tabs(
    app: &AppHandle,
    state: &AppState,
    kinds: BrowserDataClearKinds,
) -> Result<(), String> {
    let types = webkit_types(&plan::embedded_classes(kinds));
    if types.is_empty() {
        return Ok(());
    }
    let data_directory = default_profile_dir(&state.user_root());
    if !data_directory.is_dir() {
        tracing::info!(
            target: LOG_TARGET,
            "embedded browser profile does not exist yet; nothing to clear there"
        );
        return Ok(());
    }
    let webview = create_clearing_webview(app, state, data_directory)
        .map_err(|error| error.message)?;
    let result = clear_on(&webview, types).await;
    // 超时后晚到的回调只会往已经没人收的通道里发，不碰这个视图。
    let _ = webview.close();
    result
}

/// 在 GTK 主线程上发起清除，在这边等回调送回结果。
async fn clear_on(webview: &tauri::Webview, types: WebsiteDataTypes) -> Result<(), String> {
    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    webview
        .with_webview(move |platform| start_clear(&platform.inner(), types, tx))
        .map_err(|error| format!("with_webview failed: {error}"))?;
    match tokio::time::timeout(CLEAR_TIMEOUT, rx).await {
        Ok(Ok(Ok(()))) => Ok(()),
        Ok(Ok(Err(message))) => Err(format!("WebsiteDataManager clear failed: {message}")),
        Ok(Err(_)) => Err(CALLBACK_DROPPED.to_string()),
        Err(_) => Err(TIMED_OUT.to_string()),
    }
}

/// 只在 GTK 主线程上调（`with_webview` 派过来的闭包里）。发起后立即返回，不在主线程上等。
fn start_clear(
    view: &webkit2gtk::WebView,
    types: WebsiteDataTypes,
    tx: oneshot::Sender<Result<(), String>>,
) {
    let Some(manager) = view.website_data_manager() else {
        let _ = tx.send(Err(NO_DATA_MANAGER.to_string()));
        return;
    };
    manager.clear(types, ALL_TIME, gio::Cancellable::NONE, move |result| {
        let _ = tx.send(result.map_err(|error| error.to_string()));
    });
}

/// 平台无关的几类换成 WebKitGTK 的清除位。
fn webkit_types(classes: &[EmbeddedDataClass]) -> WebsiteDataTypes {
    let mut types = WebsiteDataTypes::empty();
    for class in classes {
        types |= webkit_type(*class);
    }
    types
}

fn webkit_type(class: EmbeddedDataClass) -> WebsiteDataTypes {
    match class {
        EmbeddedDataClass::DiskCache => WebsiteDataTypes::DISK_CACHE,
        EmbeddedDataClass::MemoryCache => WebsiteDataTypes::MEMORY_CACHE,
        EmbeddedDataClass::CacheStorage => WebsiteDataTypes::DOM_CACHE,
        EmbeddedDataClass::Cookies => WebsiteDataTypes::COOKIES,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn types(cache: bool, cookies: bool) -> WebsiteDataTypes {
        webkit_types(&plan::embedded_classes(BrowserDataClearKinds { cache, cookies }))
    }

    #[test]
    fn selections_map_to_the_matching_webkit_bits() {
        assert!(types(false, false).is_empty());
        assert_eq!(
            types(true, false),
            WebsiteDataTypes::DISK_CACHE
                | WebsiteDataTypes::MEMORY_CACHE
                | WebsiteDataTypes::DOM_CACHE
        );
        assert_eq!(types(false, true), WebsiteDataTypes::COOKIES);
    }

    /// Windows 上那份不清本地存储，这里也不能清：网站的 localStorage、IndexedDB 等不在里面。
    #[test]
    fn storage_is_never_cleared() {
        let storage = WebsiteDataTypes::LOCAL_STORAGE
            | WebsiteDataTypes::SESSION_STORAGE
            | WebsiteDataTypes::INDEXEDDB_DATABASES
            | WebsiteDataTypes::WEBSQL_DATABASES
            | WebsiteDataTypes::OFFLINE_APPLICATION_CACHE
            | WebsiteDataTypes::SERVICE_WORKER_REGISTRATIONS;
        assert!(!types(true, true).intersects(storage));
    }
}
