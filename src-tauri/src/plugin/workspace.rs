use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use super::registry::PluginRegistry;

mod account_scope;
mod agent_origin;
mod agent_run_audit;
mod assets;
mod blob;
mod blob_host;
mod blob_media;
mod blob_store;
mod context;
mod drop_ingest;
mod editor_save;
mod editor_surface;
mod editor_types;
mod external;
mod external_http;
mod external_rate;
mod files_dialog;
mod lifecycle;
mod package_check;
mod preview_binding;
mod preview_host_service;
mod preview_lookup;
mod preview_surface;
mod preview_workspace;
mod sdk_agent_lite_script;
mod sdk_capture_script;
mod sdk_chat_script;
mod sdk_chip_drag_script;
pub(crate) mod sdk_request_script;
mod sdk_script;
mod sdk_surface_script;
mod sdk_theme_script;
mod sdk_window_script;
mod starter_view_surface;
mod storage;
mod surface_capability;
mod theme_assets;
mod topbar_surface;
mod types;
mod verified_read;
mod window_surface;
mod worker_context;
mod worker_kv;
mod worker_lifecycle_replay;
pub use agent_origin::PluginAgentRunInput;
pub use editor_types::*;
pub use package_check::PLUGIN_PACKAGE_FILES_MISSING;
pub(crate) use preview_binding::PreviewBinding;
pub(crate) use preview_host_service::PreviewHostCall;
#[cfg(test)]
pub(crate) use preview_surface::surface_declares;
pub(crate) use preview_surface::surface_granted_capabilities;
pub use types::*;
pub(crate) use verified_read::read_verified;
pub use window_surface::PluginWindowSurfaceSession;
pub use worker_context::WorkerContextBinding;
pub use worker_kv::{WORKER_KV_LIST_DEFAULT_LIMIT, WORKER_KV_LIST_MAX_LIMIT};

const SESSION_TTL_SECS: i64 = 2 * 60 * 60;
/// 工作室预览会话从开始预览起的绝对上限：使用中照常滑动续期，但不越过它，到点须重新预览。
const PREVIEW_MAX_LIFETIME_SECS: i64 = 12 * 60 * 60;
pub(super) const MAX_ASSET_BYTES: u64 = 8 * 1024 * 1024;
const MAX_BRIDGE_MESSAGE_BYTES: usize = 1024 * 1024;
/// KV 用于插件私有的结构化配置、索引和同步游标。旧的 64 KiB / 1 MiB
/// 属于演示级额度，会迫使真实插件把业务状态拆成大量无意义的小项。
/// 大型二进制仍应使用 Blob，避免 JSON 与 SQLite 行承担文件存储职责。
pub(crate) const MAX_KV_ITEM_BYTES: usize = 8 * 1024 * 1024;
pub(super) const MAX_KV_PLUGIN_BYTES: i64 = 256 * 1024 * 1024;
/// 分片在内存里攒着，所以要同时限制并发上传数和存活时间，否则一个插件
/// 反复 begin 不 commit 就能把宿主内存吃干。
pub(super) const MAX_UPLOADS_PER_INSTANCE: usize = 4;
pub(super) const UPLOAD_TTL_SECS: i64 = 120;

pub struct PluginWorkspaceService {
    account_scope: Arc<crate::state::AccountScope>,
    registry: PluginRegistry,
    sessions: RwLock<HashMap<String, SessionRecord>>,
    uploads: RwLock<HashMap<String, UploadRecord>>,
    /// 编辑器会话（按 instance_id）绑定的文件与文档 blob。
    editor_documents: RwLock<HashMap<String, EditorDocumentRecord>>,
    emitter: RwLock<Option<WorkspaceEmitter>>,
    /// 按 user_root 缓存：账号切换自然失配；配置写回后须调 `invalidate_blob_limits`。
    blob_limits_cache: RwLock<Option<(PathBuf, (u64, i64))>>,
}

impl PluginWorkspaceService {
    #[cfg(test)]
    pub fn new(_plugin_root: PathBuf, _data_root: PathBuf, user_root: PathBuf) -> Self {
        Self::for_account_scope(Arc::new(crate::state::AccountScope::new(
            crate::state::AccountScopeSnapshot {
                tenant_id: String::new(),
                user_id: String::new(),
                user_hash: String::new(),
                user_root,
                ..Default::default()
            },
        )))
    }

    pub fn for_account_scope(account_scope: Arc<crate::state::AccountScope>) -> Self {
        Self {
            registry: PluginRegistry::for_account_scope(account_scope.clone()),
            account_scope,
            sessions: RwLock::new(HashMap::new()),
            uploads: RwLock::new(HashMap::new()),
            editor_documents: RwLock::new(HashMap::new()),
            emitter: RwLock::new(None),
            blob_limits_cache: RwLock::new(None),
        }
    }

    fn user_root(&self) -> PathBuf {
        self.account_scope.snapshot().user_root
    }

    fn scope_user_hash(&self) -> String {
        self.account_scope.snapshot().user_hash
    }

    fn plugin_root(&self) -> PathBuf {
        self.user_root().join(crate::state::paths::PLUGIN)
    }

    fn data_root(&self) -> PathBuf {
        let user_root = self.user_root();
        crate::security::UserConfig::load(&user_root)
            .plugin_data_path
            .unwrap_or_else(|| user_root.join(crate::state::paths::PLUGINDATA))
    }

    /// 当前账号的 Blob 单文件 / 总量上限（已夹到合法区间）。
    pub(super) fn blob_limits(&self) -> (u64, i64) {
        let user_root = self.user_root();
        if let Ok(cache) = self.blob_limits_cache.read() {
            if let Some((root, limits)) = cache.as_ref() {
                if *root == user_root {
                    return *limits;
                }
            }
        }
        let cfg = crate::security::UserConfig::load(&user_root);
        let (item, total) = crate::security::user_config::clamp_plugin_blob_limits(
            cfg.plugin_blob_item_limit_bytes,
            cfg.plugin_blob_total_limit_bytes,
        );
        let limits = (item, total as i64);
        if let Ok(mut cache) = self.blob_limits_cache.write() {
            *cache = Some((user_root, limits));
        }
        limits
    }

    pub fn invalidate_blob_limits(&self) {
        if let Ok(mut cache) = self.blob_limits_cache.write() {
            *cache = None;
        }
    }

    pub fn blob_item_limit(&self) -> u64 {
        self.blob_limits().0
    }

    pub fn attach_emitter<F>(&self, emitter: F)
    where
        F: Fn(PluginWorkspaceHostAction) + Send + Sync + 'static,
    {
        if let Ok(mut slot) = self.emitter.write() {
            *slot = Some(Arc::new(emitter));
        }
    }
}

#[cfg(test)]
mod account_scope_tests;
#[cfg(test)]
mod agent_surface_fixture;
#[cfg(test)]
mod agent_surface_tests;
#[cfg(test)]
mod preview_storage_tests;
