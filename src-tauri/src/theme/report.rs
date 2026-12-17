//! 跨进程的主题数据形状（命令返回值、事件 payload、`meta.json`、导入报告）。
//! 全部带 `specta::Type`，前端类型由 `codegen:commands` 生成。

use super::manifest::ThemeManifest;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;

/// 一条错误或提醒；`path` 是出问题的 manifest 字段或包内条目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeIssue {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl ThemeIssue {
    pub fn new(code: &str, message: impl Into<String>, path: Option<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            path,
        }
    }
}

/// 不在白名单（或不能进登录页）而被丢弃的 token。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DroppedToken {
    /// `light` / `dark` / `login.light` / `login.dark`。
    pub scope: String,
    pub name: String,
    pub reason: String,
}

/// 一组前景 / 背景的对比度（方案 3.5 第 7 条）。低于下限只标红，不拦。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContrastResult {
    pub mode: String,
    pub foreground: String,
    pub background: String,
    /// 取不到颜色（引用了算不出来的值）时为空，按未通过处理。
    pub ratio: Option<f64>,
    pub minimum: f64,
    pub passed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeFontInfo {
    pub slot: String,
    pub family: Option<String>,
    pub bytes: u64,
}

/// 导入报告：被丢弃的字段和文件、对比度、提醒。错误另列在 `ThemeInspectReport.errors`。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeImportReport {
    pub dropped_tokens: Vec<DroppedToken>,
    pub dropped_files: Vec<String>,
    pub contrast: Vec<ContrastResult>,
    pub warnings: Vec<ThemeIssue>,
    pub fonts: Vec<ThemeFontInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemeSource {
    Imported,
    Skill,
    Sample,
}

/// 资源的处理类别，决定前端怎么用（`blob:` 图片 / 视频、`FontFace`）。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum ThemeAssetKind {
    Background,
    Preview,
    ThemeIcon,
    WindowIcon,
    Icon,
    Font,
    Video,
}

/// 主题目录里的一个资源：`file` 是 `assets/<sha256>.<ext>`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeAssetInfo {
    pub hash: String,
    pub kind: ThemeAssetKind,
    pub mime: String,
    pub bytes: u64,
    pub file: String,
}

/// `<id>/meta.json`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeMeta {
    pub schema_version: u32,
    pub theme_id: String,
    pub imported_at_ms: u64,
    pub source: ThemeSource,
    pub package_sha256: String,
    pub package_bytes: u64,
    /// 作者在 manifest 里写的 id，只用来识别「同一主题的新版本」。
    pub author_theme_id: Option<String>,
    pub assets: Vec<ThemeAssetInfo>,
    pub report: ThemeImportReport,
}

/// 设置页主题列表的一行。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeSummary {
    pub theme_id: String,
    pub name: BTreeMap<String, String>,
    pub description: BTreeMap<String, String>,
    pub author: Option<String>,
    pub version: Option<String>,
    pub base: String,
    pub author_theme_id: Option<String>,
    pub source: ThemeSource,
    pub imported_at_ms: u64,
    /// `icon.png` 重编码后的资源哈希；没有就用 `brand.logo`，再没有就用预览图。
    pub icon_hash: Option<String>,
    pub preview_hash: Option<String>,
    pub has_layout: bool,
    /// 导入报告里有对比度未达标的组合（`meta.report.contrast` 任一项 `passed = false`）。
    pub low_contrast: bool,
    pub active: bool,
}

/// 同作者同 id 的已导入主题：导入弹窗据此问「更新」还是「另存一份」。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeUpdateCandidate {
    pub theme_id: String,
    pub version: Option<String>,
}

/// `ui_theme_inspect` 内联的预览图（≤ 1 MB 原图重编码后）。导入前包还没落盘，
/// 没有资源哈希可读，只这一处用 base64。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeInlineImage {
    pub mime: String,
    pub base64: String,
}

/// 导入前检查的结果；`ok = false` 时 `errors` 非空，导入会被拒。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeInspectReport {
    pub ok: bool,
    pub name: BTreeMap<String, String>,
    pub description: BTreeMap<String, String>,
    pub author: Option<String>,
    pub version: Option<String>,
    pub base: Option<String>,
    pub min_app_version: Option<String>,
    pub author_theme_id: Option<String>,
    pub package_bytes: u64,
    pub has_layout: bool,
    pub preview: Option<ThemeInlineImage>,
    pub errors: Vec<ThemeIssue>,
    pub report: ThemeImportReport,
    pub update_candidates: Vec<ThemeUpdateCandidate>,
}

/// `ui_theme_load` 的返回：规范化 manifest 加资源清单，不带资源内容。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemePayload {
    pub theme_id: String,
    pub manifest: ThemeManifest,
    pub assets: Vec<ThemeAssetInfo>,
    pub revision: u64,
    /// 加载的是当前生效主题且应用时铺了它的面板布局；其余情况为 `false`。
    pub layout_applied: bool,
    /// 应用时布局的哈希（前端算的），退回前据此判断用户后来改没改过布局；
    /// 不是当前生效主题或没铺布局时为空。
    pub layout_revision_at_apply: Option<u64>,
}

/// `active.json` 对前端的视图。`layout_backup` 只在退回 / 重置时带出要恢复的那份。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeActiveState {
    pub theme_id: Option<String>,
    pub history: Vec<String>,
    pub revision: u64,
    pub layout_applied: bool,
    pub layout_revision_at_apply: Option<u64>,
    pub layout_backup: Option<serde_json::Value>,
}

/// `ui_theme_changed` 的 payload。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeChangedPayload {
    pub theme_id: Option<String>,
    pub revision: u64,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemeImportStage {
    Scan,
    Extract,
    Verify,
    Commit,
}

/// `ui_theme_import_progress` 的 payload。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeImportProgress {
    pub request_id: String,
    pub stage: ThemeImportStage,
    pub done_bytes: u64,
    pub total_bytes: u64,
    pub current_entry: Option<String>,
}

/// `ui_theme_export` 的返回。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeExportResult {
    pub path: String,
    pub bytes: u64,
}
