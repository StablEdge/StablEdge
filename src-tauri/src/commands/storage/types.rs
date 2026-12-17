//! `storage_*` / `thread_*` 域共享 DTO、错误码与错误构造器。
//!
//! - [`codes`]：域级错误 code（`STORAGE_OP_FAILED` / `THREAD_OP_FAILED`），
//!   与 `src/platform/errorCodes.ts` 中同名常量一一对齐。
//! - [`UserConfigResponse`] / [`SaveConfigRequest`]：`UserConfig` 的 wire
//!   shape；`tauri-specta` 真相源，定义在 `types_config.rs`，此处 re-export。
//! - [`DirectorySizeInfo`] / [`StorageOverview`]：存储面 size 统计 DTO。
//! - [`MigrateResult`]：目录迁移的返回结构，定义在 `types_migrate.rs`，此处 re-export。
//! - [`ThreadInfo`]（公开 wire shape）/ [`ThreadInfoStored`]（私有容错读取
//!   结构）：`conversations/index.json` 与 `meta.json` 的 in-memory 表示。
//! - [`storage_err`] / [`thread_err`]：把内部 helper 的 `String` 错误映射为
//!   `SerializableError`，前缀 `<op>.<step>: <e>`。

use crate::commands::error::SerializableError;
use serde::{Deserialize, Serialize};

/// 域级错误 code。
pub mod codes {
    /// `storage_*`（config / directory_size / overview / migrate）统一
    /// operational 失败 code。
    pub const STORAGE_OP_FAILED: &str = "STORAGE_OP_FAILED";
    /// `thread_*`（list / create / update / delete / messages_*）统一
    /// operational 失败 code。
    pub const THREAD_OP_FAILED: &str = "THREAD_OP_FAILED";
}

/// `storage_*` 域内部错误构造器：把内部 helper 的 `String` 错误转为 IPC
/// `SerializableError`，`message` 前缀形如 `"<op>.<step>: <e>"` 保留定位性。
pub(super) fn storage_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(codes::STORAGE_OP_FAILED, format!("{}: {}", op_step, e))
}

/// `thread_*` 域内部错误构造器。
pub(super) fn thread_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(codes::THREAD_OP_FAILED, format!("{}: {}", op_step, e))
}

#[path = "types_config.rs"]
mod config;
pub use config::{SaveConfigRequest, UserConfigResponse};

#[path = "types_migrate.rs"]
mod migrate;
pub use migrate::MigrateResult;

#[derive(Serialize, specta::Type)]
pub struct DirectorySizeInfo {
    pub total_bytes: u64,
    pub file_count: u64,
    /// 遍历撞上预算提前停止：`total_bytes` / `file_count` 只是下限。
    pub truncated: bool,
}

/// 存储概览。
///
/// **口径纪律**：`total_bytes` 是 `user_root` 加上插件数据目录（迁到 `user_root` 之外时也算），
/// **不包含**知识库——`knowledge_base_path` 是用户可迁移的独立目录。
///
/// 除知识库外的七个分项两两不相交，相加正好等于 `total_bytes`（宿主一次遍历按顶层条目归类，
/// 「其他」也由宿主累计，不再由前端拿总量去减）。`file_count` 不含 git 目录里的文件
/// （影子仓库一次能有几万个松散对象，数进去这个数字就没有意义）。
#[derive(Serialize, specta::Type)]
pub struct StorageOverview {
    pub conversations_count: u64,
    pub total_bytes: u64,
    pub file_count: u64,
    pub conversations_dir: String,
    pub user_root: String,
    /// `{user_root}/conversations`：附件、产出与子代理报告。对话正文在 user.db 里，算在 `database_bytes`。
    pub conversations_bytes: u64,
    /// `{user_root}/worktrees`：隔离工作树与子代理沙箱槽位，含影子仓库。
    pub worktrees_bytes: u64,
    /// `worktrees_bytes` 里 git 目录的部分（主要是非 git 项目的影子仓库）。
    pub worktrees_git_bytes: u64,
    /// `user_root` 顶层的数据库文件（user.db 及其他 `*.db`，含 WAL）。
    pub database_bytes: u64,
    /// `{user_root}/cache` + `{user_root}/image_payloads`。
    pub cache_bytes: u64,
    /// `{user_root}/plugin` + 插件数据目录。合并成一项是因为用户视角只关心"插件占了多少"。
    pub plugin_bytes: u64,
    pub plugin_data_path: String,
    /// `{user_root}/runtime/ai`。
    pub ai_runtime_bytes: u64,
    /// 其余：skills、memory、runtime 下除 ai 外的目录、配置文件等。
    pub other_bytes: u64,
    /// 统计时读不了而跳过的条目数（被占用、无权限等）；非零时各项是下限。
    pub skipped_entries: u64,
    /// `knowledge_base_path` 递归体积。**不在** `total_bytes` 内。
    pub knowledge_base_bytes: u64,
    pub knowledge_base_path: String,
}

/// `thread_*` 索引/列表的**对外 wire shape**，Rust 单边定义 →
/// `tauri-specta` 生成 `src/generated/commands.ts::ThreadInfo` → 前端契约推导。
///
/// 字段约定（Phase 2b 迁入生成链时固化，与 Phase 2a 前手写 `ThreadInfoRow` 保持一致）：
/// - `id` / `title`：`String`。
/// - `created_at` / `updated_at` / `msg_count` / `token_count`：`i64`，
///   通过 `codegen.rs::BigIntExportBehavior::Number` 导出为 TS `number`，
///   不引入 `bigint`（与 `storage_*` 域的 `u64` 字段一致）。
/// - `is_pinned`：`bool`。
/// - `summary`：`Option<String>` → TS `string | null`。
/// - `workspace_uuid`：`Option<String>` → TS `string | null`；`None` 表示全局
///   对话，创建时写入且不可通过 `thread_update` 修改。
/// - `cache_epoch`：缓存前缀阶段，正整数；旧数据缺失时按 `1` 读取。
/// - 三条 `*_fingerprint`：缓存前缀结构状态；旧数据缺失时按空字符串读取。
///
/// 本类型**不挂 `#[serde(default)]`**：宿主始终写出全部字段，wire shape
/// 要求前端读到完整字段，因此 TS 生成类型中四条 `Option` 字段都是 required
/// (`string | null` 而非 `string | null | undefined`)。旧 / 残缺 JSON 的
/// 容错读取由私有 [`ThreadInfoStored`] 承担，避免 specta 从
/// `#[serde(default)]` 推导出 `?:` 把 wire 放松成"可缺省"。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
pub struct ThreadInfo {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub is_pinned: bool,
    pub msg_count: i64,
    pub token_count: i64,
    pub summary: Option<String>,
    pub workspace_uuid: Option<String>,
    pub cache_epoch: u64,
    pub history_trim_fingerprint: String,
    pub structure_fingerprint: String,
    pub scope_fingerprint: String,
    pub model_config_fingerprint: String,
    /// JSON 编码的通用 cache boundary；None 表示无待提交边界。
    pub cache_boundary_pending: Option<String>,
    pub usage_segment_id: Option<String>,
    pub mode_signature: Option<String>,
    /// 由 `thread_fork` 分叉而来时的来源；创建后不再改写。
    pub forked_from: Option<ThreadForkOrigin>,
    /// 归档时间（毫秒）；`None` = 没归档。只由 `thread_set_archived` 写，`upsert_thread` 不碰（0.4.7）。
    pub archived_at: Option<i64>,
}

/// 分叉来源：父对话与分叉点（父对话中最后一个被复制的 assistant 回合）。
/// `cache_epoch` 是分叉时父对话的缓存阶段：子对话仍处于 epoch 1 时，
/// 以 `(thread_id, cache_epoch)` 派生 provider 缓存亲和键，复用父对话前缀缓存。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub struct ThreadForkOrigin {
    pub thread_id: String,
    pub anchor_turn_id: String,
    pub forked_at: i64,
    #[serde(default = "default_cache_epoch")]
    pub cache_epoch: u64,
    /// 由子执行线转成正式对话时，被复制的子代理隐藏线程；此时 `thread_id` 是派出它的主对话，
    /// `anchor_turn_id` 是派发那一轮（带记忆时）或空（不带记忆，新对话里没有主对话内容）。
    #[serde(default)]
    pub subagent_thread_id: Option<String>,
}

/// 私有的"容错读取"结构：读旧版或残缺的 `index.json` / `meta.json` 时用，
/// 四条历史上可选的字段缺失时回落到 `Default::default()`，避免整个 Vec
/// 解析失败 → `unwrap_or_default()` 丢库 → `rebuild_index` 重建丢标题。
///
/// 仅在 `read_index` / `rebuild_index` 的本地文件 I/O 分支使用；构造完
/// 成后立即 `.into()` 转成 wire `ThreadInfo`，不暴露给 IPC 层。
#[derive(Deserialize)]
pub(super) struct ThreadInfoStored {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub msg_count: i64,
    #[serde(default)]
    pub token_count: i64,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub workspace_uuid: Option<String>,
    #[serde(default = "default_cache_epoch")]
    pub cache_epoch: u64,
    #[serde(default)]
    pub history_trim_fingerprint: String,
    #[serde(default)]
    pub structure_fingerprint: String,
    #[serde(default)]
    pub scope_fingerprint: String,
    #[serde(default)]
    pub model_config_fingerprint: String,
    #[serde(default)]
    pub cache_boundary_pending: Option<String>,
    #[serde(default)]
    pub usage_segment_id: Option<String>,
    #[serde(default)]
    pub mode_signature: Option<String>,
    #[serde(default)]
    pub archived_at: Option<i64>,
}

pub(super) const fn default_cache_epoch() -> u64 {
    1
}

#[derive(Deserialize, specta::Type)]
pub struct ThreadCacheMetadataPatch {
    #[serde(default)]
    pub model_config_fingerprint: Option<String>,
    #[serde(default)]
    pub cache_boundary_pending: Option<String>,
}

impl From<ThreadInfoStored> for ThreadInfo {
    fn from(s: ThreadInfoStored) -> Self {
        Self {
            id: s.id,
            title: s.title,
            created_at: s.created_at,
            updated_at: s.updated_at,
            is_pinned: s.is_pinned,
            msg_count: s.msg_count,
            token_count: s.token_count,
            summary: s.summary,
            workspace_uuid: s.workspace_uuid,
            cache_epoch: s.cache_epoch.max(default_cache_epoch()),
            history_trim_fingerprint: s.history_trim_fingerprint,
            structure_fingerprint: s.structure_fingerprint,
            scope_fingerprint: s.scope_fingerprint,
            model_config_fingerprint: s.model_config_fingerprint,
            cache_boundary_pending: s.cache_boundary_pending,
            usage_segment_id: s.usage_segment_id,
            mode_signature: s.mode_signature,
            forked_from: None,
            archived_at: s.archived_at,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_info_stored_missing_workspace_uuid_defaults_none() {
        let raw = r#"{
            "id": "t1",
            "title": "hi",
            "created_at": 1,
            "updated_at": 2
        }"#;
        let stored: ThreadInfoStored = serde_json::from_str(raw).expect("parse");
        let info = ThreadInfo::from(stored);
        assert!(info.workspace_uuid.is_none());
        assert_eq!(info.cache_epoch, 1);
        assert!(info.history_trim_fingerprint.is_empty());
        assert!(info.structure_fingerprint.is_empty());
        assert!(info.scope_fingerprint.is_empty());
        assert!(info.model_config_fingerprint.is_empty());
        assert!(info.cache_boundary_pending.is_none());
        assert!(info.usage_segment_id.is_none());
        assert!(info.mode_signature.is_none());
    }

    #[test]
    fn thread_info_round_trips_workspace_uuid() {
        let info = ThreadInfo {
            id: "t2".into(),
            title: "proj".into(),
            created_at: 10,
            updated_at: 20,
            is_pinned: false,
            msg_count: 0,
            token_count: 0,
            summary: None,
            workspace_uuid: Some("ws-uuid".into()),
            cache_epoch: 3,
            history_trim_fingerprint: "trim-v1".into(),
            structure_fingerprint: "structure-v1".into(),
            scope_fingerprint: "scope-v1".into(),
            model_config_fingerprint: "models-v1".into(),
            cache_boundary_pending: Some(r#"{"reason":"withdraw","baseCacheEpoch":3}"#.into()),
            usage_segment_id: Some("usage-segment-1".into()),
            mode_signature: Some("chat_mode=agent;harness=0".into()),
            forked_from: None,
            archived_at: None,
        };
        let json = serde_json::to_string(&info).expect("serialize");
        let back: ThreadInfo = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.workspace_uuid.as_deref(), Some("ws-uuid"));
        assert_eq!(back.cache_epoch, 3);
        assert_eq!(back.history_trim_fingerprint, "trim-v1");
        assert_eq!(back.structure_fingerprint, "structure-v1");
        assert_eq!(back.scope_fingerprint, "scope-v1");
        assert_eq!(back.model_config_fingerprint, "models-v1");
        assert!(back.cache_boundary_pending.is_some());
        assert_eq!(back.usage_segment_id.as_deref(), Some("usage-segment-1"));
        assert_eq!(
            back.mode_signature.as_deref(),
            Some("chat_mode=agent;harness=0")
        );
    }
}
