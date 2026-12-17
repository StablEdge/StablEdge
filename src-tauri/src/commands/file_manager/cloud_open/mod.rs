//! 云盘文件下载到本机缓存后打开（方案 §3.7）。
//!
//! - [`cloud_open_cached`]：宿主用凭据租约取对象元数据，版本没变就复用缓存，否则流式下载
//!   （发 `cloud_open_progress` 进度、可取消），再按 `action` 打开：`system` 系统默认程序、
//!   `handler:<token>` 选定的程序（见 `open_handlers`）、`reveal` 在文件夹中显示、`none`
//!   只下载（前端再交给外部编辑器等）、`preview` 签发应用内预览 URL（PDF / 视频 / 音频，
//!   见 [`preview`]）。
//! - [`cloud_open_cancel`]：取消进行中的下载。
//! - 本地副本的修改**不回写**云盘（前端打开前提示）；回写放到 0.4.5。
//! - 可执行与脚本类：系统打开 / 选定程序在下载前就拒绝（`FS_OPEN_EXECUTABLE_BLOCKED`）。

mod cache;
// 两个 Tauri command 只在 GUI 宿主编译；缓存、会话与请求登记给 `cloud_drive` 共用，纯终端保留。
#[cfg(feature = "gui")]
mod command;
pub(crate) mod fetch;
pub(crate) mod preview;
#[cfg(test)]
mod tests;

use crate::commands::error::{CommandResult, SerializableError};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, OnceLock};

type CloudOpenError = SerializableError;
pub(crate) use cache::{normalize_object_uuid, safe_file_name};
#[cfg(feature = "gui")]
pub use command::{
    __cmd__cloud_open_cached, __cmd__cloud_open_cancel, cloud_open_cached, cloud_open_cancel,
};
/// 只给 codegen 的 `collect_commands!` 用。
#[cfg(feature = "codegen")]
pub use command::{__specta__fn__cloud_open_cached, __specta__fn__cloud_open_cancel};

/// 供 `cloud_drive` 复用的对象元数据：`(服务端文件名, 字节数)`；目录报校验错误。
pub(crate) async fn fetch_name_and_size(
    session: &fetch::Session,
    uuid: &str,
) -> CommandResult<(String, u64)> {
    let remote = fetch::fetch_object(session, uuid).await?;
    Ok((remote.name, remote.size_bytes))
}

pub(crate) mod codes {
    /// 云盘下载失败（未登录、网络、服务端错误、写缓存失败）。
    pub const CLOUD_OPEN_FAILED: &str = "CLOUD_OPEN_FAILED";
    /// 单文件超过下载后打开的上限（200 MiB），改用云盘网页下载。
    pub const CLOUD_OPEN_TOO_LARGE: &str = "CLOUD_OPEN_TOO_LARGE";
    /// 用户取消了下载。
    pub const CLOUD_OPEN_CANCELLED: &str = "CLOUD_OPEN_CANCELLED";
    /// `preview` 动作：扩展名不是 PDF / 视频 / 音频（或查不到媒体类型），不签发预览 URL。
    pub const CLOUD_PREVIEW_UNSUPPORTED: &str = "CLOUD_PREVIEW_UNSUPPORTED";
}

/// 单文件上限，与 data URL 上限一致。
pub(crate) const MAX_FILE_BYTES: u64 = 200 * 1024 * 1024;
/// 启动时清理多久没用过的缓存。
const STALE_AFTER_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// 前端生成的请求标识的长度上限（只用于取消与进度关联）。
const MAX_REQUEST_ID_LEN: usize = 64;
const ACTION_SYSTEM: &str = "system";
const ACTION_REVEAL: &str = "reveal";
const ACTION_NONE: &str = "none";
const ACTION_PREVIEW: &str = "preview";
const ACTION_HANDLER_PREFIX: &str = "handler:";

#[derive(Debug, Clone, PartialEq, Eq)]
enum CloudOpenAction {
    System,
    Reveal,
    Handler(String),
    None,
    /// 只下载，再签发 `stabledge-cloud-preview` 预览 URL。
    Preview,
}

fn parse_action(raw: &str) -> Option<CloudOpenAction> {
    match raw {
        ACTION_SYSTEM => Some(CloudOpenAction::System),
        ACTION_REVEAL => Some(CloudOpenAction::Reveal),
        ACTION_NONE => Some(CloudOpenAction::None),
        ACTION_PREVIEW => Some(CloudOpenAction::Preview),
        _ => raw
            .strip_prefix(ACTION_HANDLER_PREFIX)
            .filter(|token| !token.is_empty())
            .map(|token| CloudOpenAction::Handler(token.to_string())),
    }
}

impl CloudOpenAction {
    /// 会把文件交给别的程序运行的动作（可执行类要在下载前拒绝）。
    fn launches(&self) -> bool {
        matches!(self, Self::System | Self::Handler(_))
    }
}

pub(crate) fn is_valid_request_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_REQUEST_ID_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CloudOpenResult {
    /// 本机缓存里的文件路径。
    pub path: String,
    /// 是否直接复用了缓存（没有下载）。
    pub reused: bool,
    /// `preview` 动作签发的预览 URL（只含不透明 token）；其它动作为 `None`。
    pub preview_url: Option<String>,
}

fn in_flight() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static IN_FLIGHT: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    IN_FLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_in_flight() -> std::sync::MutexGuard<'static, HashMap<String, Arc<AtomicBool>>> {
    match in_flight().lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// 进行中的请求登记；离开作用域时注销。
pub(crate) struct InFlight(String);

impl InFlight {
    pub(crate) fn register(request_id: &str) -> (Self, Arc<AtomicBool>) {
        let flag = Arc::new(AtomicBool::new(false));
        lock_in_flight().insert(request_id.to_string(), flag.clone());
        (Self(request_id.to_string()), flag)
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        lock_in_flight().remove(&self.0);
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 启动 / 切换账号后清理 7 天没用过的缓存（后台执行，失败只记日志）。
pub(crate) fn spawn_prune_stale(user_root: PathBuf) {
    crate::runtime::spawn_background(async move {
        let root = cache::cache_root(&user_root);
        let pruned = tokio::task::spawn_blocking(move || {
            cache::prune_stale(&root, now_ms(), STALE_AFTER_MS)
        })
        .await;
        match pruned {
            Ok(count) if count > 0 => {
                tracing::info!(count, "cloud open cache: pruned stale objects")
            }
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "cloud open cache: prune task failed"),
        }
    });
}

/// `preview` 动作的媒体类型；其它动作返回 `Ok(None)`。
fn preview_media_type(
    op: &'static str,
    action: &CloudOpenAction,
    file_name: &str,
) -> CommandResult<Option<&'static str>> {
    if *action != CloudOpenAction::Preview {
        return Ok(None);
    }
    preview::media_type_for_name(file_name)
        .map(Some)
        .ok_or_else(|| {
            SerializableError::new(
                codes::CLOUD_PREVIEW_UNSUPPORTED,
                format!("{op}: file type cannot be previewed in the app"),
            )
        })
}
