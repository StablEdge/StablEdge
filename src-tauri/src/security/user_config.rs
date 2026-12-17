use crate::storage::db::open_user_db;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub use crate::prompt::generated_contract::PromptOverride;
use crate::prompt::generated_contract::SCHEMA_VERSION as PROMPT_SCHEMA_VERSION;

/// 知识库路径的账号归属规则（默认路径、旧共享目录映射与拒绝），单独成块。
#[path = "user_config_kb.rs"]
mod kb;
pub use kb::reject_legacy_shared_kb_target;

/// 提示词补充的两个落盘字段与宽容读取。
#[path = "user_config_prompts.rs"]
mod prompts;

/// 命令行无人值守权限的宽容读取（Q-318 S1）。
#[path = "user_config_cli.rs"]
mod cli;

const PREFERENCES_FILE: &str = "preferences.json";
pub const AI_RUNTIME_BUDGET_MIN_BYTES: u64 = 512 * 1024 * 1024;
pub const AI_RUNTIME_BUDGET_MAX_BYTES: u64 = 1024 * 1024 * 1024 * 1024;
pub const AI_RUNTIME_BUDGET_DEFAULT_BYTES: u64 = 64 * 1024 * 1024 * 1024;

pub const PLUGIN_BLOB_ITEM_MIN_BYTES: u64 = 1024 * 1024;
pub const PLUGIN_BLOB_ITEM_MAX_BYTES: u64 = 256 * 1024 * 1024;
pub const PLUGIN_BLOB_ITEM_DEFAULT_BYTES: u64 = 64 * 1024 * 1024;
pub const PLUGIN_BLOB_TOTAL_MIN_BYTES: u64 = 64 * 1024 * 1024;
pub const PLUGIN_BLOB_TOTAL_MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub const PLUGIN_BLOB_TOTAL_DEFAULT_BYTES: u64 = 512 * 1024 * 1024;

/// 把用户填写或落盘里的 Blob 配额夹到合法区间，并保证总量 ≥ 单文件。
pub fn clamp_plugin_blob_limits(item_bytes: u64, total_bytes: u64) -> (u64, u64) {
    let item = item_bytes.clamp(PLUGIN_BLOB_ITEM_MIN_BYTES, PLUGIN_BLOB_ITEM_MAX_BYTES);
    let mut total = total_bytes.clamp(PLUGIN_BLOB_TOTAL_MIN_BYTES, PLUGIN_BLOB_TOTAL_MAX_BYTES);
    if total < item {
        total = item;
    }
    (item, total)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AccessScope {
    Restricted,
    Full,
}

pub(crate) const PROMPT_OVERRIDE_MAX_CHARS: usize = 64 * 1024; // 单条补充字数上限，终端读接口原样回给客户端

/// User preferences — persisted in `{user_root}/user.db:user_config`.
/// Paths like `cache`, `conversations` are derived from user_root. Plugin data may be
/// explicitly moved outside the account container and is therefore stored as an override.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserConfig {
    pub knowledge_base_path: PathBuf,
    /// 自定义插件运行数据根；`None` 使用 `{user_root}/plugindata`。
    #[serde(default)]
    pub plugin_data_path: Option<PathBuf>,
    pub access_scope: AccessScope,
    pub setup_completed: bool,
    #[serde(default = "UserConfig::default_workspace_paths")]
    pub workspace_paths: Vec<PathBuf>,
    #[serde(default = "UserConfig::default_retention_days")]
    pub output_retention_days: u32,
    #[serde(default = "UserConfig::default_ai_runtime_budget_bytes")]
    pub ai_runtime_budget_bytes: u64,
    /// 单个插件 Blob 对象上限；缺省 64 MiB。
    #[serde(default = "UserConfig::default_plugin_blob_item_limit_bytes")]
    pub plugin_blob_item_limit_bytes: u64,
    /// 每个插件 Blob 合计上限；缺省 512 MiB。
    #[serde(default = "UserConfig::default_plugin_blob_total_limit_bytes")]
    pub plugin_blob_total_limit_bytes: u64,
    /// 旧版「受保护产品目录」持久白名单，0.4.6 起不生效，只读不写：加载时数一下条数打日志
    /// 就丢弃（见 `discard_legacy_product_allowlist`），不交给 `ProductScope`；
    /// 下次保存不再写出，等于一次性清空。放行改由插件创建模式在运行期授予。
    #[serde(default, rename = "product_allowlist", skip_serializing)]
    pub legacy_product_allowlist: Vec<PathBuf>,
    #[serde(default = "UserConfig::default_allow_unsigned_plugins")]
    pub allow_unsigned_plugins: bool,
    /// 读写用 [`Self::all_prompt_overrides`] / [`Self::split_prompt_overrides`]，不要只看这一个字段。
    #[serde(default, deserialize_with = "prompts::deserialize_lenient")]
    pub prompt_overrides: Vec<PromptOverride>,
    /// 0.4.6 不认识的管线的补充（见 `user_config_prompts.rs`）。
    #[serde(default, deserialize_with = "prompts::deserialize_lenient")]
    pub prompt_overrides_ext: Vec<PromptOverride>,
    #[serde(default)]
    pub plugin_studio_enabled: bool,
    /// Agent 能否读取用户手开终端的日志（`.stabledge/.cache/terminal_log/`）。
    /// 关闭后只开放 Agent 自己命令的日志；缺省开启。
    #[serde(default = "UserConfig::default_agent_reads_user_terminal_logs")]
    pub agent_reads_user_terminal_logs: bool,
    /// 命令行（`stabledge exec` / `stabledge acp`）无人值守轮最多到哪一档；缺省只读。
    #[serde(default, deserialize_with = "cli::deserialize_lenient")]
    pub cli_unattended_profile: crate::channel::config::RemotePermission,
    /// 设为常驻的无界面插件：桌面与远程对话每轮都签发，其余插件需按对话点名。
    #[serde(default)]
    pub resident_plugin_ids: Vec<String>,
    /// 设为常驻的外置窗口插件：登录后随应用启动打开主窗口（用户 11-14 定）。与上面那份分开存，
    /// 因为 `resident_plugin_ids` 的语义是「每轮签给 Agent」，频道与线程安全守卫都按它判定。
    #[serde(default)]
    pub resident_window_plugin_ids: Vec<String>,
    /// 旧版随启动设置（`open_on_startup` + 已授予 `ui.window.autostart`）是否已迁进窗口常驻名单。
    #[serde(default)]
    pub window_autostart_migrated: bool,
    /// Host-owned Connector settings. Provider secrets are never serialized here.
    #[serde(default)]
    pub channel_config: crate::channel::config::ChannelConfig,
}

impl UserConfig {
    fn default_retention_days() -> u32 {
        30
    }

    pub fn default_ai_runtime_budget_bytes() -> u64 {
        AI_RUNTIME_BUDGET_DEFAULT_BYTES
    }

    pub fn default_plugin_blob_item_limit_bytes() -> u64 {
        PLUGIN_BLOB_ITEM_DEFAULT_BYTES
    }

    pub fn default_plugin_blob_total_limit_bytes() -> u64 {
        PLUGIN_BLOB_TOTAL_DEFAULT_BYTES
    }

    pub fn default_allow_unsigned_plugins() -> bool {
        true
    }

    pub fn default_agent_reads_user_terminal_logs() -> bool {
        true
    }

    pub fn preferences_file(user_root: &std::path::Path) -> PathBuf {
        user_root.join(PREFERENCES_FILE)
    }

    pub fn load(user_root: &std::path::Path) -> Self {
        match Self::load_strict(user_root) {
            Ok(config) => config,
            Err(error) => {
                tracing::warn!(%error, "UserConfig load fell back to defaults");
                Self::default_config(user_root)
            }
        }
    }

    /// 启动/切号使用的 fail-closed 读取。数据库高于当前版本、损坏或配置 JSON
    /// 不可解析时必须向上传播，禁止伪装成全新账号继续运行。
    pub fn load_strict(user_root: &std::path::Path) -> Result<Self, String> {
        let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
        if let Some(raw) = conn
            .query_row(
                "SELECT config_json FROM user_config WHERE id = 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("read user_config: {error}"))?
        {
            let mut config = serde_json::from_str::<UserConfig>(&raw)
                .map_err(|error| format!("parse user_config: {error}"))?;
            config.discard_legacy_product_allowlist();
            config.remap_legacy_shared_kb_path(user_root);
            return Ok(config);
        }

        if let Some(mut config) = Self::load_legacy_json(user_root) {
            config.discard_legacy_product_allowlist();
            config.remap_legacy_shared_kb_path(user_root);
            Self::save_to_conn(&conn, &config)?;
            return Ok(config);
        }
        Ok(Self::default_config(user_root))
    }

    /// 丢弃旧版持久白名单，非空时打一条日志说明清掉了几条。
    fn discard_legacy_product_allowlist(&mut self) {
        let dropped = std::mem::take(&mut self.legacy_product_allowlist).len();
        if dropped > 0 {
            tracing::warn!(
                "0.4.6 起不再使用受保护目录持久白名单，已忽略 {dropped} 条，\
                 需要时会在插件创建模式里重新授权"
            );
        }
    }

    pub fn save(&self, user_root: &std::path::Path) -> Result<(), String> {
        std::fs::create_dir_all(user_root)
            .map_err(|e| format!("Failed to create user root: {}", e))?;
        let conn = open_user_db(user_root).map_err(|e| format!("Open user.db error: {e}"))?;
        Self::save_to_conn(&conn, self)
    }

    fn load_legacy_json(user_root: &std::path::Path) -> Option<Self> {
        let path = Self::preferences_file(user_root);
        let content = std::fs::read_to_string(&path).ok()?;
        serde_json::from_str::<UserConfig>(&content).ok()
    }

    fn save_to_conn(conn: &rusqlite::Connection, config: &Self) -> Result<(), String> {
        let json =
            serde_json::to_string_pretty(config).map_err(|e| format!("Serialize error: {e}"))?;
        conn.execute(
            "INSERT OR REPLACE INTO user_config (id, config_json, updated_at) VALUES (1, ?1, ?2)",
            params![json, Utc::now().to_rfc3339()],
        )
        .map_err(|e| format!("Write user_config error: {e}"))?;
        Ok(())
    }

    /// 已打开工作区列表；阿尔法阶段默认空（不再预置桌面/文档/下载）。
    pub fn default_workspace_paths() -> Vec<PathBuf> {
        Vec::new()
    }

    pub fn default_config(user_root: &std::path::Path) -> Self {
        Self {
            knowledge_base_path: Self::default_kb_path(user_root),
            plugin_data_path: None,
            access_scope: AccessScope::Restricted,
            setup_completed: false,
            workspace_paths: Self::default_workspace_paths(),
            output_retention_days: 30,
            ai_runtime_budget_bytes: Self::default_ai_runtime_budget_bytes(),
            plugin_blob_item_limit_bytes: Self::default_plugin_blob_item_limit_bytes(),
            plugin_blob_total_limit_bytes: Self::default_plugin_blob_total_limit_bytes(),
            legacy_product_allowlist: Vec::new(),
            allow_unsigned_plugins: Self::default_allow_unsigned_plugins(),
            prompt_overrides: Vec::new(),
            prompt_overrides_ext: Vec::new(),
            plugin_studio_enabled: false,
            agent_reads_user_terminal_logs: Self::default_agent_reads_user_terminal_logs(),
            cli_unattended_profile: crate::channel::config::RemotePermission::default(),
            resident_plugin_ids: Vec::new(),
            resident_window_plugin_ids: Vec::new(),
            window_autostart_migrated: false,
            channel_config: crate::channel::config::ChannelConfig::default(),
        }
    }

    pub fn validate_prompt_overrides(overrides: &[PromptOverride]) -> Result<(), String> {
        let mut identities = std::collections::HashSet::new();
        for item in overrides {
            if item.schema_version != PROMPT_SCHEMA_VERSION {
                return Err("unsupported prompt override schema version".to_string());
            }
            if item.content.chars().count() > PROMPT_OVERRIDE_MAX_CHARS {
                return Err(format!(
                    "prompt override exceeds {PROMPT_OVERRIDE_MAX_CHARS} characters"
                ));
            }
            if item.enabled && item.content.trim().is_empty() {
                return Err("enabled prompt override must not be empty".to_string());
            }
            if !identities.insert((item.pipeline, item.slot)) {
                return Err("duplicate prompt override pipeline/slot".to_string());
            }
        }
        Ok(())
    }

    pub fn ensure_directories(&self, user_root: &std::path::Path) -> Result<(), String> {
        if directory_availability(&self.knowledge_base_path) != "available" {
            // Only the account default (`<user_root>/KnowledgeBase`) may be bootstrapped, whether
            // or not setup has completed: it lives inside the account container, and accounts
            // remapped from the retired shared default start without it. A persisted
            // custom/external path may be an offline removable volume; recreating it would
            // silently produce an empty replacement at the mount point.
            if self.uses_account_default_kb(user_root) {
                std::fs::create_dir_all(&self.knowledge_base_path).map_err(|e| {
                    format!(
                        "Failed to create {}: {}",
                        self.knowledge_base_path.display(),
                        e
                    )
                })?;
            } else {
                return Err(format!(
                    "KNOWLEDGE_BASE_UNAVAILABLE: {}",
                    self.knowledge_base_path.display()
                ));
            }
        }
        if let Some(path) = &self.plugin_data_path {
            // A configured override is an external reference, not a directory that startup may
            // recreate. If its volume is offline, creating the same path on the fallback
            // filesystem would make an empty plugin data root look authoritative.
            if directory_availability(path) != "available" {
                return Err(format!("PLUGIN_DATA_UNAVAILABLE: {}", path.display()));
            }
        }
        Ok(())
    }
}

pub fn directory_availability(path: &std::path::Path) -> &'static str {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() && std::fs::read_dir(path).is_ok() => "available",
        _ => "unavailable",
    }
}

#[cfg(test)]
#[path = "user_config_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "user_config_prompts_tests.rs"]
mod prompts_tests;

#[cfg(test)]
#[path = "user_config_kb_tests.rs"]
mod kb_tests;
