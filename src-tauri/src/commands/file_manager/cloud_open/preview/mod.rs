//! 云盘文件应用内预览（PDF / 视频 / 音频）：`cloud_open_cached` 的 `preview` 动作下载到
//! cloud-open 缓存后，在这里签发一个**不透明 token**，页面经自定义协议 `stabledge-cloud-preview`
//! 按 token 读取缓存文件（0.4.6 网盘第 4 项：大文件不再经 IPC 拼 Blob）。
//!
//! - URL 由宿主拼好交给前端：`<CLOUD_PREVIEW_ORIGIN>/<token>/<文件名百分号编码>`，只带 token、
//!   不带路径；不开 asset 协议。
//! - token 表只在进程内存里（[`tokens`]）：滑动过期 10 分钟、最多 16 个、记下签发时的
//!   `user_root`，换账号后失效。
//! - 媒体类型门：按扩展名查 `crate::media_types`，只放行 `PREVIEW_MEDIA_PREFIXES`，
//!   其余签发前就拒绝（`CLOUD_PREVIEW_UNSUPPORTED`）。
//! - 协议 handler 与判定顺序见 [`protocol`]。

mod codes;
mod constants;
// 协议 handler 接在 Tauri 自定义协议上，只在 GUI 宿主编译。
#[cfg(feature = "gui")]
mod protocol;
mod tokens;

#[cfg(all(test, feature = "gui"))]
mod protocol_tests;
#[cfg(all(test, feature = "gui"))]
mod tests;

#[cfg(feature = "gui")]
pub(crate) use constants::CLOUD_PREVIEW_SCHEME;
#[cfg(feature = "gui")]
pub(crate) use protocol::handle;

use constants::{CLOUD_PREVIEW_ORIGIN, PREVIEW_MEDIA_PREFIXES};
use std::path::Path;
use std::time::Instant;
use tokens::{global_table, lock_table};

/// 按文件名的扩展名查媒体类型；查不到或不在允许的前缀里时返回 `None`。
pub(crate) fn media_type_for_name(file_name: &str) -> Option<&'static str> {
    Path::new(file_name)
        .extension()
        .and_then(|ext| ext.to_str())
        .and_then(crate::media_types::media_type_for_extension)
        .filter(|media_type| {
            PREVIEW_MEDIA_PREFIXES
                .iter()
                .any(|prefix| media_type.starts_with(prefix))
        })
}

/// 预览 URL；文件名段只给 PDF 查看器标题用，宿主解析时忽略。
pub(crate) fn preview_url(token: &str, file_name: &str) -> String {
    if file_name.is_empty() {
        format!("{CLOUD_PREVIEW_ORIGIN}/{token}")
    } else {
        format!(
            "{CLOUD_PREVIEW_ORIGIN}/{token}/{}",
            urlencoding::encode(file_name)
        )
    }
}

/// 给缓存里的文件签发（或复用）token，返回预览 URL。路径先 canonicalize 再入表。
pub(crate) fn issue_preview_url(
    user_root: &Path,
    object_uuid: &str,
    path: &Path,
    media_type: &'static str,
) -> std::io::Result<String> {
    let canonical = std::fs::canonicalize(path)?;
    let file_name = canonical
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let token = lock_table(global_table()).issue(
        user_root,
        object_uuid,
        canonical,
        media_type,
        Instant::now(),
    );
    Ok(preview_url(&token, &file_name))
}

/// 当前账号下还有活 token 的对象 UUID；缓存回收（`cache::evict_lru`）时一并保留。
pub(crate) fn live_object_uuids(user_root: &Path) -> Vec<String> {
    lock_table(global_table()).live_object_uuids(user_root, Instant::now())
}
