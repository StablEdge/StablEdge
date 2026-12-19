//! macOS：内嵌浏览器多身份的数据隔离（mac 分支专属，保护清单 §81）。
//!
//! Windows 上每个身份一个 WebView2 `data_directory`（`browser_identities/<id>/`）；WKWebView 不认
//! `data_directory`，对应物是 `WKWebsiteDataStore dataStoreForIdentifier:`（wry 的
//! `data_store_identifier`，macOS 14+）。规则：
//! - **默认身份**继续用 `defaultDataStore`：用户现有登录态都在里面，换 store 会全部丢失；
//! - 自建身份：身份 id 经 SHA-256 稳定映射成 16 字节标识，跨重启不变，同一身份始终落在同一个 store；
//! - macOS 13 及以下没有自定义 store（wry 会静默回落默认 store，且直接调
//!   `dataStoreForIdentifier:` 会因方法不存在而崩溃），所有身份照旧共用默认 store。
//!
//! 标签创建（`browser_tab::create`）、§74 Cookie 同步按 Profile 目录取仓库
//! （`agent_browser::cookies::webkit`）、删除身份时清理 store 都经这里，保证三处对同一身份算出同一个 store。

use crate::agent_browser::profile::DEFAULT_IDENTITY_ID;
use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_foundation::NSUUID;
use objc2_web_kit::WKWebsiteDataStore;
use sha2::{Digest, Sha256};
use std::path::Path;
use tauri::webview::WebviewBuilder;
use tauri::Runtime;

/// 支持 `dataStoreForIdentifier:` 的最低 Darwin 主版本（macOS 14 = Darwin 23），与 wry 的判断一致。
const MIN_DARWIN_FOR_CUSTOM_STORE: u32 = 23;
/// 映射命名空间：改动会让所有自建身份换到新 store（登录态丢失），不要改。
const STORE_ID_NAMESPACE: &[u8] = b"stabledge.browser-identity.data-store.v1\0";

/// 身份 id → 16 字节 store 标识（纯函数）。按 RFC 9562 置 version 8 / variant 位，NSUUID 能正常显示。
pub(crate) fn store_id_for_identity(identity_id: &str) -> [u8; 16] {
    let digest = Sha256::new()
        .chain_update(STORE_ID_NAMESPACE)
        .chain_update(identity_id.as_bytes())
        .finalize();
    let mut id = [0u8; 16];
    id.copy_from_slice(&digest[..16]);
    id[6] = (id[6] & 0x0f) | 0x80;
    id[8] = (id[8] & 0x3f) | 0x80;
    id
}

/// 该身份应绑定的自定义 store；`None` 表示用默认 store（默认身份，或系统不支持自定义 store）。
pub(crate) fn identity_store_id(identity_id: &str, darwin_major: Option<u32>) -> Option<[u8; 16]> {
    let supported = darwin_major.is_some_and(|v| v >= MIN_DARWIN_FOR_CUSTOM_STORE);
    (supported && identity_id != DEFAULT_IDENTITY_ID).then(|| store_id_for_identity(identity_id))
}

/// 身份 Profile 目录（`{user_root}/browser_identities/<id>`）→ 身份 id；不是这种形状的目录返回 `None`。
pub(crate) fn identity_of_profile_dir(data_dir: &Path) -> Option<&str> {
    let parent = data_dir.parent()?.file_name()?.to_str()?;
    if parent != crate::state::paths::BROWSER_IDENTITIES {
        return None;
    }
    let id = data_dir.file_name()?.to_str()?;
    crate::commands::browser_identity::validate_identity_id(id)
        .ok()
        .map(|()| id)
}

/// 当前系统上身份应绑定的自定义 store。
fn current_store_id(identity_id: &str) -> Option<[u8; 16]> {
    identity_store_id(identity_id, crate::macos_version::darwin_major())
}

/// 给浏览器标签的 builder 绑上身份的 data store（默认身份 / 低版本系统原样返回）。
pub(crate) fn apply<R: Runtime>(
    builder: WebviewBuilder<R>,
    identity_id: &str,
) -> WebviewBuilder<R> {
    match current_store_id(identity_id) {
        Some(id) => builder.data_store_identifier(id),
        None => builder,
    }
}

/// 主线程上取 Profile 目录对应的 data store（§74 Cookie 同步的 Profile 来源用）。
/// 认不出身份的目录按默认 store 处理（与改动前一致）。
pub(crate) fn data_store_for_profile(
    data_dir: &Path,
    mtm: MainThreadMarker,
) -> Retained<WKWebsiteDataStore> {
    match identity_of_profile_dir(data_dir).and_then(current_store_id) {
        Some(id) => {
            let identifier = NSUUID::from_bytes(id);
            // SAFETY: 主线程调用（持有 MainThreadMarker）；只在 macOS 14+ 走到这里（current_store_id 已判断）。
            unsafe { WKWebsiteDataStore::dataStoreForIdentifier(&identifier, mtm) }
        }
        // SAFETY: 主线程调用。
        None => unsafe { WKWebsiteDataStore::defaultDataStore(mtm) },
    }
}

/// 删除自建身份后清掉它的 data store（best-effort，不阻塞删除命令）。
/// 标签刚关、WebView 尚未释放时 WebKit 会报「store 正在使用」，只记日志，残留的 store 不被任何身份引用。
pub(crate) fn forget(identity_id: &str) {
    let Some(id) = current_store_id(identity_id) else {
        return;
    };
    let app = match crate::host::gui::app_handle() {
        Ok(app) => app,
        Err(error) => {
            tracing::warn!(target: "stabledge::browser_identity", %error, "remove identity data store skipped: no app handle");
            return;
        }
    };
    tauri::async_runtime::spawn(async move {
        if let Err(error) = app.remove_data_store(id).await {
            tracing::warn!(target: "stabledge::browser_identity", %error, "remove identity data store failed; orphan store left, harmless");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn store_id_is_stable_and_distinct() {
        let a = store_id_for_identity("8d0c0f1e-1111-4a2b-9c3d-000000000001");
        assert_eq!(
            a,
            store_id_for_identity("8d0c0f1e-1111-4a2b-9c3d-000000000001")
        );
        assert_ne!(
            a,
            store_id_for_identity("8d0c0f1e-1111-4a2b-9c3d-000000000002")
        );
        assert_ne!(a, [0u8; 16]);
        assert_eq!(a[6] >> 4, 8);
        assert_eq!(a[8] >> 6, 0b10);
    }

    #[test]
    fn default_identity_and_old_macos_use_default_store() {
        assert_eq!(identity_store_id(DEFAULT_IDENTITY_ID, Some(25)), None);
        assert_eq!(identity_store_id("work", Some(22)), None);
        assert_eq!(identity_store_id("work", None), None);
        assert_eq!(
            identity_store_id("work", Some(23)),
            Some(store_id_for_identity("work"))
        );
    }

    #[test]
    fn profile_dir_maps_back_to_identity() {
        let root = PathBuf::from("/u/root").join(crate::state::paths::BROWSER_IDENTITIES);
        assert_eq!(
            identity_of_profile_dir(&root.join("work-1")),
            Some("work-1")
        );
        assert_eq!(
            identity_of_profile_dir(&root.join(DEFAULT_IDENTITY_ID)),
            Some(DEFAULT_IDENTITY_ID)
        );
        assert_eq!(
            identity_of_profile_dir(Path::new("/u/root/other/work-1")),
            None
        );
        assert_eq!(identity_of_profile_dir(&root.join("bad id")), None);
    }
}
