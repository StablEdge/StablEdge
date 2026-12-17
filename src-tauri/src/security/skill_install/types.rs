use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SkillInstallSource {
    LocalDirectory {
        path: String,
    },
    LocalZip {
        path: String,
    },
    HttpsArchive {
        url: String,
    },
    GithubRepo {
        url: String,
        #[serde(default)]
        reference: Option<String>,
    },
}

impl SkillInstallSource {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::LocalDirectory { .. } => "local_directory",
            Self::LocalZip { .. } => "local_zip",
            Self::HttpsArchive { .. } => "https_archive",
            Self::GithubRepo { .. } => "github_repo",
        }
    }

    /// 来源描述（本地路径或 URL），写进合集的 `source_ref`。
    pub fn reference(&self) -> &str {
        match self {
            Self::LocalDirectory { path } | Self::LocalZip { path } => path,
            Self::HttpsArchive { url } | Self::GithubRepo { url, .. } => url,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SkillSourceTrust {
    Untrusted,
    Local,
    ThirdParty,
    OfficialMarketplace,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallPreviewRequest {
    pub source: SkillInstallSource,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallCommitRequest {
    pub preview_token: String,
    pub candidate_id: String,
    pub candidate_hash: String,
    /// 以下三项只有 Agent 经网关提交时带，用来定位宿主本轮状态与审批票据；设置页命令不带。
    #[serde(default)]
    #[specta(optional)]
    pub approval_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub thread_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub turn_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type, Default)]
pub struct SkillInstallMetadata {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SkillInstallRiskLevel {
    Info,
    Warning,
    High,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallRisk {
    pub code: String,
    pub level: SkillInstallRiskLevel,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallCandidate {
    pub candidate_id: String,
    pub relative_path: String,
    pub candidate_hash: String,
    pub metadata: SkillInstallMetadata,
    pub files: Vec<SkillInstallFile>,
    pub risks: Vec<SkillInstallRisk>,
    /// 同名 Skill 已安装（提交将覆盖更新，行为 #3）。
    #[serde(default)]
    pub already_installed: bool,
    /// 同名 Skill 当前所属合集；作为合集提交时会改归入新合集（行为 #3）。
    #[serde(default)]
    pub existing_bundle_id: Option<String>,
    /// 候选的文件总数（Q-75）。`files` 可能只列出前若干个，以本字段为准。
    #[serde(default)]
    pub file_count: u64,
    /// 候选全部文件的字节数之和（Q-75）。
    #[serde(default)]
    pub total_bytes: u64,
    /// `files` 是否被截断（用户安装预览超过展示上限时为 true；企业同步预览不截断）。
    #[serde(default)]
    pub files_truncated: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallPreviewResult {
    pub preview_token: String,
    pub expires_at: i64,
    pub source_type: String,
    pub source_hash: String,
    pub source_trust: SkillSourceTrust,
    pub install_root: String,
    pub candidates: Vec<SkillInstallCandidate>,
    pub risks: Vec<SkillInstallRisk>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub signature: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallCommitResult {
    pub installed: bool,
    pub name: String,
    pub candidate_hash: String,
    pub synced_count: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkillBundleRequest {
    pub name: String,
}

/// 批量提交：同一预览里的多个候选一次安装（一次 reload，全成或全回滚）。
/// 批量路径不校验单个 candidate_hash：整个来源以 `source_hash` 校验，候选目录再逐个重算。
#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkillInstallCommitManyRequest {
    pub preview_token: String,
    pub candidate_ids: Vec<String>,
    #[serde(default)]
    pub bundle: Option<SkillBundleRequest>,
    /// 同 `SkillInstallCommitRequest`：只有 Agent 经网关提交时带。
    #[serde(default)]
    #[specta(optional)]
    pub approval_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub thread_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub turn_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkillInstallBatchResult {
    /// 实际安装的 Skill 名（按请求顺序）。
    pub installed: Vec<String>,
    pub bundle_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkillBundleMember {
    pub skill_uuid: String,
    pub skill_name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkillBundleSummary {
    pub bundle_id: String,
    pub name: String,
    pub kind: String,
    pub source_type: String,
    pub source_ref: String,
    /// 毫秒时间戳。
    pub installed_at: i64,
    pub members: Vec<SkillBundleMember>,
    pub enabled_count: u32,
    pub member_count: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillUninstallRequest {
    pub name: String,
    /// 该 Skill 已发布到部门 / 企业时必填：`"keep"`（仅本机移除，企业 Skill 保留）或
    /// `"delete"`（同时删除企业 Skill，所有安装者一并卸载）。未发布 / 未登记时忽略。
    #[serde(default)]
    pub enterprise_action: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillUninstallResult {
    pub uninstalled: bool,
    pub name: String,
    pub synced_count: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillLegacySource {
    /// 可导入来源路径；兼容旧版 StablEdge 目录及外部 Agent 产品目录。
    pub path: String,
    /// `legacy_*` 或 `external_{claude,agents,agent,cursor}`。
    pub location_type: String,
    pub candidate_count: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
pub struct SkillInstallContext {
    pub install_root: String,
    pub legacy_sources: Vec<SkillLegacySource>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SkillsRegistryChangedPayload {
    pub reason: String,
    pub synced_count: u32,
}
