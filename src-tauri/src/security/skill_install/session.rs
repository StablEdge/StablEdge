//! 安装服务的会话内部类型（从 `mod.rs` 拆出，保持入口文件在行数上限内）。

use super::staging::PreparedCandidate;
use super::SkillInstallMetadata;
use std::path::PathBuf;

#[derive(Clone)]
pub(super) struct PreviewEntry {
    pub(super) expires_at: i64,
    pub(super) preview_root: PathBuf,
    pub(super) source_root: PathBuf,
    pub(super) source_hash: String,
    pub(super) candidates: Vec<ValidatedCandidate>,
    /// 企业 readable 下行预览：commit 不读 SKILL.md，直接写 carrier 哨兵（见 `carrier`）。
    pub(super) enterprise_sync: bool,
    /// 本地目录来源的规范路径；carrier 规则 2（已知 CLI 目录）据此判定，其余来源为 `None`。
    pub(super) origin_dir: Option<PathBuf>,
    /// `SkillInstallSource::kind()`；批量提交建合集时写 `skill_bundle.source_type`。
    pub(super) source_type: String,
    /// 来源描述（本地路径 / URL）；写 `skill_bundle.source_ref`。
    pub(super) source_ref: String,
    /// 宿主预览时冻结的风险码，提交时交给 `approval_ticket::decide`（Q375 强制确认据此命中）。
    pub(super) host_risk_codes: Vec<String>,
}

#[derive(Clone)]
pub(super) struct ValidatedCandidate {
    pub(super) prepared: PreparedCandidate,
    pub(super) metadata: SkillInstallMetadata,
}

#[derive(Clone)]
pub(super) struct AccountBinding {
    pub(super) user_hash: String,
    pub(super) user_root: PathBuf,
    pub(super) skills_dir: PathBuf,
    pub(super) staging_root: PathBuf,
    pub(super) active: bool,
}
