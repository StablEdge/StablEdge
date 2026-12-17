//! `UserConfig` 的 wire shape（`tauri-specta` 真相源）：读取用的 [`UserConfigResponse`]
//! 与保存用的 [`SaveConfigRequest`]。由 `types` 原样 re-export，对外路径不变。

use crate::channel::config::RemotePermission;
use crate::security::user_config::{AccessScope, PromptOverride, UserConfig};
use serde::{Deserialize, Serialize};

#[derive(Serialize, specta::Type)]
pub struct UserConfigResponse {
    pub knowledge_base_path: String,
    /// Runtime probe only; an unavailable external path is never recreated implicitly.
    pub knowledge_base_availability: String,
    /// External directories can be intentionally shared by multiple account scopes.
    pub knowledge_base_external: bool,
    /// 0.4.5 前的整机共享默认知识库（`~/StablEdge/KnowledgeBase`）实际路径，供提示与前端预拦。
    pub legacy_shared_kb_path: String,
    /// 知识库页一次性说明的宿主判断：本账号正用按账号默认路径，且旧共享目录存在且非空
    /// （见 [`UserConfig::should_notice_legacy_shared_kb`]）。
    pub legacy_shared_kb_present: bool,
    pub plugin_data_path: Option<String>,
    pub access_scope: String,
    pub setup_completed: bool,
    pub output_retention_days: u32,
    pub ai_runtime_budget_bytes: u64,
    pub plugin_blob_item_limit_bytes: u64,
    pub plugin_blob_total_limit_bytes: u64,
    pub allow_unsigned_plugins: bool,
    pub prompt_overrides: Vec<PromptOverride>,
    pub plugin_studio_enabled: bool,
    pub agent_reads_user_terminal_logs: bool,
    /// 命令行无人值守轮最多到哪一档（Q-318 S1）。
    pub cli_unattended_profile: RemotePermission,
}

impl UserConfigResponse {
    pub fn from_config(c: &UserConfig, user_root: &std::path::Path) -> Self {
        let normalized_root = user_root
            .canonicalize()
            .unwrap_or_else(|_| user_root.to_path_buf());
        let normalized_kb = c
            .knowledge_base_path
            .canonicalize()
            .unwrap_or_else(|_| c.knowledge_base_path.clone());
        let legacy_shared_kb = crate::storage::paths_ext::legacy_shared_kb_path();
        Self {
            knowledge_base_path: c.knowledge_base_path.to_string_lossy().to_string(),
            knowledge_base_availability: crate::security::user_config::directory_availability(
                &c.knowledge_base_path,
            )
            .to_owned(),
            knowledge_base_external: !normalized_kb.starts_with(normalized_root),
            legacy_shared_kb_present: c
                .should_notice_legacy_shared_kb(user_root, &legacy_shared_kb),
            legacy_shared_kb_path: legacy_shared_kb.to_string_lossy().to_string(),
            plugin_data_path: c
                .plugin_data_path
                .as_ref()
                .map(|path| path.to_string_lossy().to_string()),
            access_scope: match c.access_scope {
                AccessScope::Restricted => "restricted".to_string(),
                AccessScope::Full => "full".to_string(),
            },
            setup_completed: c.setup_completed,
            output_retention_days: c.output_retention_days,
            ai_runtime_budget_bytes: c.ai_runtime_budget_bytes,
            plugin_blob_item_limit_bytes: c.plugin_blob_item_limit_bytes,
            plugin_blob_total_limit_bytes: c.plugin_blob_total_limit_bytes,
            allow_unsigned_plugins: c.allow_unsigned_plugins,
            prompt_overrides: c.all_prompt_overrides(),
            plugin_studio_enabled: c.plugin_studio_enabled,
            agent_reads_user_terminal_logs: c.agent_reads_user_terminal_logs,
            cli_unattended_profile: c.cli_unattended_profile,
        }
    }
}

#[derive(Deserialize, specta::Type)]
pub struct SaveConfigRequest {
    pub knowledge_base_path: String,
    pub access_scope: String,
    pub setup_completed: bool,
    /// 缺省 → 宿主 [`default_retention`] = 30。手写契约历史上这里是 `?`
    /// 可选；迁到 specta 真相源后通过 `#[specta(optional)]` 显式登记，
    /// 前端不传该字段走宿主默认值的 wire shape 被保留。
    #[serde(default = "default_retention")]
    #[specta(optional)]
    pub output_retention_days: u32,
    #[serde(default = "default_ai_runtime_budget")]
    #[specta(optional)]
    pub ai_runtime_budget_bytes: u64,
    /// 缺省 → 保持宿主既有值，避免只改知识库路径时把 Blob 配额打回默认。
    #[serde(default)]
    #[specta(optional)]
    pub plugin_blob_item_limit_bytes: Option<u64>,
    #[serde(default)]
    #[specta(optional)]
    pub plugin_blob_total_limit_bytes: Option<u64>,
    #[serde(default)]
    #[specta(optional)]
    pub allow_unsigned_plugins: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub prompt_overrides: Option<Vec<PromptOverride>>,
    #[serde(default)]
    #[specta(optional)]
    pub plugin_studio_enabled: Option<bool>,
    /// 缺省 → 保持宿主既有值。
    #[serde(default)]
    #[specta(optional)]
    pub agent_reads_user_terminal_logs: Option<bool>,
    /// 缺省 → 保持宿主既有值。
    #[serde(default)]
    #[specta(optional)]
    pub cli_unattended_profile: Option<RemotePermission>,
}

fn default_retention() -> u32 {
    30
}

fn default_ai_runtime_budget() -> u64 {
    UserConfig::default_ai_runtime_budget_bytes()
}
