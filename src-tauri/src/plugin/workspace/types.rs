use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::Arc;

use crate::plugin::manifest::{PluginWorkspaceManifest, PluginWorkspacePlacement};

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceOpenRequest {
    pub plugin_id: String,
    pub workspace_id: String,
    pub placement: PluginWorkspacePlacement,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkspaceSession {
    pub plugin_id: String,
    pub workspace_id: String,
    pub instance_id: String,
    pub nonce: String,
    pub placement: PluginWorkspacePlacement,
    pub title: String,
    pub url: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginTopbarSurfaceOpenRequest {
    pub plugin_id: String,
    pub item_id: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginTopbarSurfaceSession {
    pub plugin_id: String,
    pub item_id: String,
    pub instance_id: String,
    pub nonce: String,
    pub url: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceKvRequest {
    pub instance_id: String,
    pub key: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceKvSetRequest {
    pub instance_id: String,
    pub key: String,
    pub value_json: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceBlobBeginRequest {
    pub instance_id: String,
    pub media_type: String,
    pub total_bytes: u64,
    pub filename: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceBlobChunkRequest {
    pub instance_id: String,
    pub upload_id: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceBlobUploadRequest {
    pub instance_id: String,
    pub upload_id: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceBlobRequest {
    pub instance_id: String,
    pub blob_id: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceOpenExternalRequest {
    pub instance_id: String,
    pub url: String,
    pub user_activated: bool,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceCaptureAttachmentRequest {
    pub instance_id: String,
    pub blob_id: String,
    pub thread_id: String,
    pub provider_id: String,
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkspaceCaptureAttachment {
    pub path: String,
    pub name: String,
    pub mime_type: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceAgentTriggerAuditRequest {
    pub instance_id: String,
    pub trigger_id: String,
    pub thread_id: String,
    pub has_capture: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkspaceBlobRef {
    pub blob_id: String,
    /// 当前 Workspace 会话签发的同源根路径 URL。会话关闭后失效；持久化时只保存
    /// `blob_id`，重开后通过 `storage.blob.resolve()` 获取新的 `src`。
    pub src: String,
    pub media_type: String,
    pub size_bytes: u64,
    pub filename: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceContextRequest {
    pub instance_id: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkspaceStorageUsage {
    pub kv_used_bytes: u64,
    pub kv_total_limit_bytes: u64,
    pub kv_item_limit_bytes: u64,
    pub blob_used_bytes: u64,
    pub blob_total_limit_bytes: u64,
    pub blob_item_limit_bytes: u64,
}

/// Persistent Host-owned blob created for a background Worker.
///
/// Unlike a Workspace blob it has no browser `src`: the Worker can read it only through the
/// chunked `host.blob.read` broker call, preserving account/plugin/worker isolation.
#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkerBlobRef {
    pub blob_id: String,
    pub media_type: String,
    pub size_bytes: u64,
    pub filename: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginWorkspaceContextPublishRequest {
    pub instance_id: String,
    pub context_json: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkspaceContextSnapshot {
    pub version: u64,
    pub context_json: String,
    pub updated_at: i64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginWorkspaceDescriptor {
    pub plugin_id: String,
    pub plugin_name: String,
    pub workspace: PluginWorkspaceManifest,
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginWorkspaceHostAction {
    pub action: String,
    pub instance_id: Option<String>,
    pub plugin_id: Option<String>,
    pub workspace_id: Option<String>,
    pub placement: Option<PluginWorkspacePlacement>,
    /// Agent 发起 open 时所在的对话：UI 把插件锚定到它，只随该对话的消息签发绑定。
    pub thread_id: Option<String>,
    pub event: Option<String>,
    pub payload: Option<serde_json::Value>,
}

pub(super) type WorkspaceEmitter = Arc<dyn Fn(PluginWorkspaceHostAction) + Send + Sync>;

#[derive(Debug, Clone)]
pub(super) struct SessionRecord {
    pub scope_user_hash: String,
    pub plugin_id: String,
    pub version: String,
    pub workspace_id: String,
    pub entrypoint: String,
    pub bridge_version: String,
    pub default_worker_id: Option<String>,
    pub surface_kind: String,
    pub host_theme: bool, // manifest `ui.theme` 在签发会话时定下，见 theme_assets.rs
    pub instance_id: String,
    pub token: String,
    pub nonce: String,
    pub expires_at: i64,
    pub context: Option<SessionContextSnapshot>,
    pub context_rate_window_started_at: i64,
    pub context_rate_count: u32,
    /// 读限流计数（原子，read 锁下即可计数）；clone 共享同一计数器。
    pub context_read_rate: Arc<ContextReadRate>,
    pub preview_source: Option<PreviewAssetSource>,
}

pub(super) use super::preview_binding::PreviewAssetSource;

/// 分片上传的内存暂存。只有 `blob_commit` 会把 `buffer` 落盘，中途放弃的上传
/// 随 TTL 过期即可，不留磁盘痕迹。
#[derive(Debug, Clone)]
pub(super) struct UploadRecord {
    pub instance_id: String,
    pub plugin_id: String,
    pub workspace_id: String,
    pub media_type: String,
    pub filename: Option<String>,
    pub declared_bytes: u64,
    pub buffer: Vec<u8>,
    pub expires_at: i64,
}

#[derive(Debug, Clone)]
pub(super) struct SessionContextSnapshot {
    pub version: u64,
    pub value: serde_json::Value,
    pub updated_at: i64,
    pub size_bytes: u64,
}

#[derive(Debug)]
pub struct PluginWorkspaceAsset {
    pub bytes: Vec<u8>,
    pub content_type: &'static str,
    pub is_html: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum PluginWorkspaceError {
    #[error("plugin workspace is not available")]
    NotFound,
    #[error("plugin workspace is disabled")]
    Disabled,
    #[error("plugin workspace placement is not allowed")]
    PlacementDenied,
    #[error("plugin workspace session is invalid or expired")]
    SessionExpired,
    #[error("plugin workspace asset path is invalid")]
    UnsafePath,
    #[error("plugin workspace asset is missing or changed")]
    AssetInvalid,
    /// 打开前核对包文件失败：入口或清单登记的界面文件缺失、被改（见 `package_check`）。
    #[error("plugin package files are missing or damaged")]
    PackageFilesMissing,
    #[error("plugin workspace storage failed")]
    Storage,
    #[error("plugin workspace permission denied")]
    PermissionDenied,
    #[error("plugin workspace KV item `{key}` is too large ({actual_bytes} > {limit_bytes})")]
    KvItemTooLarge {
        key: String,
        actual_bytes: u64,
        limit_bytes: u64,
    },
    #[error("plugin workspace KV quota exceeded for `{key}` ({projected_bytes} > {limit_bytes})")]
    KvTotalQuotaExceeded {
        key: String,
        used_bytes: u64,
        actual_bytes: u64,
        projected_bytes: u64,
        limit_bytes: u64,
    },
    #[error("plugin workspace blob item is too large ({actual_bytes} > {limit_bytes})")]
    BlobItemTooLarge { actual_bytes: u64, limit_bytes: u64 },
    #[error("plugin workspace blob quota exceeded ({projected_bytes} > {limit_bytes})")]
    BlobTotalQuotaExceeded {
        used_bytes: u64,
        actual_bytes: u64,
        projected_bytes: u64,
        limit_bytes: u64,
    },
    /// `agent.context` 快照超过单次发布上限。与存储配额无关——曾复用
    /// `QuotaExceeded`，作者拿到“存储额度已用完”去清 KV，怎么清都没用。
    #[error("plugin workspace context snapshot is too large ({actual_bytes} > {limit_bytes})")]
    ContextTooLarge { actual_bytes: u64, limit_bytes: u64 },
    #[error("plugin workspace storage quota exceeded")]
    QuotaExceeded,
    /// 写侧限流：`context.publish` / blob 上传等在窗口内超过上限。
    #[error("plugin workspace request rate limited")]
    RateLimited,
    /// 读侧限流：`get_context` 在窗口内超限。曾与写侧共用变体，Agent 只读过频也拿到“发布过于频繁”。
    #[error("plugin workspace context read rate limited")]
    ReadRateLimited,
    /// `invoke_action` 已投递，但插件在生效窗口内没发布更高版本的 snapshot；区别于 `REQUEST_FAILED`。
    #[error("plugin workspace snapshot was not updated within the apply window")]
    SnapshotNotUpdated,
    #[error("plugin external URL could not be opened")]
    ExternalOpenFailed,
    /// `invoke_action` / `emit` 的事件名为空或超长；曾报 `UnsafePath`（「资源路径无效」）。
    #[error("plugin workspace action event is invalid ({actual_bytes}/{limit_bytes} bytes)")]
    ActionEventInvalid { actual_bytes: u64, limit_bytes: u64 },
    /// payload 序列化后超过单条上限；曾报 `QuotaExceeded`（「存储额度已用完」）。
    #[error("plugin workspace action payload is too large ({actual_bytes} > {limit_bytes})")]
    ActionPayloadTooLarge { actual_bytes: u64, limit_bytes: u64 },
}

/// `get_context` 的读限流计数，放在原子量里由 `Arc` 共享，读路径只拿 sessions 的 **read** 锁：
/// 曾用 write 锁计数，并行只读与 `context.publish` 抢同一把写锁，只读并发形同虚设。
#[derive(Debug, Default)]
pub(super) struct ContextReadRate {
    window_started_at: std::sync::atomic::AtomicI64,
    count: std::sync::atomic::AtomicU32,
}

impl ContextReadRate {
    pub(super) fn new(now: i64) -> Arc<Self> {
        Arc::new(Self {
            window_started_at: std::sync::atomic::AtomicI64::new(now),
            count: std::sync::atomic::AtomicU32::new(0),
        })
    }

    /// 在 `window_secs` 的滑动窗口内尝试占用一次读配额；超过 `limit` 返回 `false`。
    pub(super) fn try_acquire(&self, now: i64, window_secs: i64, limit: u32) -> bool {
        use std::sync::atomic::Ordering;

        let started = self.window_started_at.load(Ordering::Acquire);
        if now.saturating_sub(started) >= window_secs
            && self
                .window_started_at
                .compare_exchange(started, now, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
        {
            self.count.store(0, Ordering::Release);
        }
        let previous = self.count.fetch_add(1, Ordering::AcqRel);
        if previous >= limit {
            self.count.fetch_sub(1, Ordering::AcqRel);
            return false;
        }
        true
    }
}
