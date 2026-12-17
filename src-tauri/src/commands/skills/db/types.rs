use serde::{Deserialize, Serialize};

// `PartialEq`：upsert 据此判断合并结果与库内行是否完全一致，一致就不写库。
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, specta::Type)]
pub struct SkillRow {
    /// 本地单调递增序号，首次录入时分配（= 现有最大 id + 1），同步时保留。
    #[serde(default)]
    pub id: i64,
    /// 本地稳定标识（UUID v4），首次录入时生成，同步时保留。
    #[serde(default)]
    pub uuid: String,
    pub name: String,
    /// 用户侧自定义显示名；为空时前端回退到 `name`。同步时保留。
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub version: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_builtin: bool,
    #[serde(default)]
    pub source_path: String,
    /// 首次录入时间（毫秒）；同步时保留，不被覆盖。
    #[serde(default)]
    pub created_at: i64,
    /// 内容修改时间（毫秒）：`dir_hash` 变化时刷新。
    #[serde(default)]
    pub updated_at: i64,
    /// 整个 skill 目录内容的 sha256（相对路径 + 内容）；用作本地与云端/分支
    /// 版本的差异校验锚点。同步 / 编辑保存时重算。
    #[serde(default)]
    pub dir_hash: String,
    #[serde(default)]
    pub installed_at: i64,
    #[serde(default)]
    pub last_used_at: Option<i64>,
    #[serde(default)]
    pub use_count: i64,
    #[serde(default)]
    pub uid: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default = "default_official")]
    pub scope_type: String,
    #[serde(default = "default_zero")]
    pub scope_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default = "default_general")]
    pub category: String,
    #[serde(default)]
    pub tags: String,
    #[serde(default)]
    pub icon_url: String,
    #[serde(default)]
    pub latest_hash: String,
    #[serde(default)]
    pub synced_hash: String,
    #[serde(default)]
    pub pinned_hash: String,
    #[serde(default)]
    pub forked_from: String,
    #[serde(default)]
    pub fork_depth: i64,
    #[serde(default = "default_public")]
    pub visibility: String,
    #[serde(default = "default_active")]
    pub status: String,
    #[serde(default)]
    pub package_url: String,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
    /// sidecar 上一轮扫描对该目录的解析失败原因（如 frontmatter 非法）；空串 = 正常。
    /// 非空时该 Skill 暂不可用但行（含 `uuid`）保留，前端据此显示原因。
    #[serde(default)]
    pub sync_error: String,
    /// 派生字段（不落 `skill_registry` 列）：`"cli"` / `"mcp"` / `None`，由
    /// `skill_ability_link`（owner_kind=skill）按 `carrier_constants::CARRIER_PRIORITY` 计算，
    /// 只在 `skill_db_list` 返回前填充；库内读写恒为 `None`。
    #[serde(default)]
    pub carrier: Option<String>,
}

fn default_true() -> bool {
    true
}
fn default_official() -> String {
    "official".to_string()
}
fn default_zero() -> String {
    "0".to_string()
}
fn default_general() -> String {
    "general".to_string()
}
fn default_public() -> String {
    "public".to_string()
}
fn default_active() -> String {
    "active".to_string()
}
/// 用户空间 skill 的默认来源。规范来源包括：
/// `agent`（Agent 创建）/ `builtin`（内置）/ `marketplace`（Stabledge 库）/
/// `thirdparty`（第三方库）/ `upload`（用户上传）/ `plugin`（插件携带）。
/// 历史值 `local` 语义等同 `agent`。
fn default_source() -> String {
    "agent".to_string()
}
