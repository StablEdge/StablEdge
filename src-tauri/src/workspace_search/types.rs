//! `workspace_search` / `workspace_replace` 的 wire 形状（camelCase serde + specta）。
//!
//! 全部为结构化 DTO——检索结果是 `file/line/column/preview/matchText`，
//! **不是**原始 rg 文本（区别于 Security Gateway `/secure/search` 的
//! `output: String` 历史形状，二者服务不同消费者：前者面向工作区搜索面板 UI，
//! 后者面向 agent 只读检索）。
//! 替换（`WorkspaceReplace*`）只有图形版命令用，只在 `gui` 下编。
//! 检索命令的请求 / 响应（`WorkspaceSearchRequest` / `WorkspaceSearchResult`）也只在 `gui` 下编；
//! 两种构建都有的 SFTP 兜底遍历只接受检索条件 [`WorkspaceSearchCriteria`]。

#[cfg(feature = "gui")]
use serde::Deserialize;
use serde::Serialize;
use specta::Type;

/// 检索条件：SFTP 兜底遍历（[`super::sftp_walk`]）只认这些字段。
///
/// Security Gateway 的远端检索直接构造它；图形版命令从 `WorkspaceSearchRequest::criteria`
/// 转出。不带 `search_id` / `workspace_uuid`（图形版命令的请求标识与工作区定位），也不带
/// `context`：上下文行只有 rg 参数用，SFTP 兜底不出上下文行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceSearchCriteria {
    /// `"content"` | `"files"`（见 `constants::MODE_*`）。
    pub mode: String,
    pub query: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    pub include: Vec<String>,
    pub exclude: Vec<String>,
    /// `0` = 未指定（见 `accumulate::effective_limit`）。
    pub limit: u32,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchRequest {
    pub search_id: String,
    /// `"content"` | `"files"`（见 `constants::MODE_*`）。
    pub mode: String,
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub context: u32,
    #[serde(default)]
    pub limit: u32,
    pub workspace_uuid: Option<String>,
}

#[cfg(feature = "gui")]
impl WorkspaceSearchRequest {
    /// 转出检索条件（远端没有 rg 时交给 SFTP 兜底遍历）。
    pub fn criteria(&self) -> WorkspaceSearchCriteria {
        WorkspaceSearchCriteria {
            mode: self.mode.clone(),
            query: self.query.clone(),
            case_sensitive: self.case_sensitive,
            whole_word: self.whole_word,
            regex: self.regex,
            include: self.include.clone(),
            exclude: self.exclude.clone(),
            limit: self.limit,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchMatch {
    pub path: String,
    /// 1-based 行号。
    pub line: u32,
    /// 1-based 起始列（按字符数，非字节数）。
    pub column: u32,
    /// 1-based 结束列（不含）。
    pub end_column: u32,
    /// 命中所在行的预览文本（已按 [`crate::workspace_search::constants::PREVIEW_LINE_MAX_CHARS`] 截断）。
    pub preview: String,
    /// 命中的原文片段。
    pub match_text: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchFileGroup {
    pub path: String,
    pub matches: Vec<WorkspaceSearchMatch>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchResult {
    pub search_id: String,
    /// `"ok"` | `"truncated"` | `"cancelled"`（见 `constants::STATUS_*`）。
    pub status: String,
    /// 远端无 rg、退化为 SFTP 遍历兜底时为 `true`。
    pub degraded: bool,
    pub files: Vec<WorkspaceSearchFileGroup>,
    pub match_count: u32,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplacePreviewRequest {
    pub search_id: String,
    pub query: String,
    pub replacement: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub exclude: Vec<String>,
    pub workspace_uuid: Option<String>,
    /// 只对这些路径预览替换；缺省时按 query/include/exclude 重新检索候选文件。
    #[serde(default)]
    pub selected_paths: Option<Vec<String>>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplacePreviewFile {
    pub path: String,
    pub match_count: u32,
    /// 原始内容的 sha256 十六进制摘要；apply 阶段用于检测冲突。
    pub content_hash: String,
    /// 原始文件 mtime（毫秒）；apply 阶段用于检测冲突。
    pub mtime_ms: i64,
    /// `-`/`+` 前缀的简化 diff 预览行，数量受
    /// [`crate::workspace_search::constants::REPLACE_PREVIEW_DIFF_MAX_LINES`] 限制。
    pub preview_diff_lines: Vec<String>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplacePreviewResult {
    /// 短期有效、不可伪造的一次性 token（apply 阶段必须携带）。
    pub token: String,
    pub expires_at_ms: i64,
    pub files: Vec<WorkspaceReplacePreviewFile>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceApplyRequest {
    pub token: String,
    pub selected_paths: Vec<String>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceApplyFileResult {
    pub path: String,
    /// `"ok"` | `"conflict"` | `"error"`（见 `constants::APPLY_STATUS_*`）。
    pub status: String,
    pub message: Option<String>,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReplaceApplyResult {
    pub results: Vec<WorkspaceReplaceApplyFileResult>,
    pub ok_count: u32,
    pub conflict_count: u32,
    pub error_count: u32,
}
