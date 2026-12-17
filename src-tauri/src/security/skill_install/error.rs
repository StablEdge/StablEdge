use crate::security::archive_extract::ArchiveExtractError;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SkillInstallError {
    #[error("安装来源无效")]
    InvalidSource,
    #[error("仅允许 HTTPS 下载来源")]
    InsecureSource,
    #[error("远程来源不受支持")]
    UnsupportedRemoteSource,
    #[error("安装来源不存在或不可访问")]
    SourceUnavailable,
    #[error("安装包超过允许大小")]
    ArchiveTooLarge,
    #[error("安装包包含过多文件")]
    TooManyFiles,
    #[error("安装包中的单个文件超过允许大小")]
    FileTooLarge,
    #[error("安装包解压后超过允许大小")]
    ExpandedSizeTooLarge,
    #[error("安装包中有文件的压缩比异常地高")]
    CompressionRatioTooHigh,
    #[error("安装包包含不安全路径")]
    UnsafePath,
    #[error("安装来源包含不允许的符号链接，请选择主副本目录（如 ~/.agents/skills）")]
    SymlinkRejected,
    #[error("未找到 SKILL.md")]
    ManifestMissing,
    #[error("Skill 目录包含多义的 SKILL.md")]
    ManifestAmbiguous,
    #[error("Skill 候选无效")]
    CandidateInvalid,
    #[error("Sidecar 尚未就绪")]
    SidecarUnavailable,
    #[error("账号作用域正在切换或尚未绑定")]
    ScopeUnavailable,
    #[error("Sidecar 校验 Skill 失败")]
    SidecarValidationFailed,
    #[error("预览令牌无效、已使用或已过期")]
    PreviewTokenInvalid,
    #[error("预览后来源内容已变化")]
    SourceChanged,
    #[error("Skill 名称无效")]
    InvalidSkillName,
    #[error("安装文件操作失败")]
    Io(#[source] std::io::Error),
    #[error("下载 Skill 失败")]
    DownloadFailed,
    #[error("安装后运行时重载失败")]
    ReloadFailed,
    #[error("安装后注册表同步失败")]
    RegistrySyncFailed,
    #[error("安装失败且回滚未完整完成")]
    RollbackFailed,
    #[error("批量安装的候选为空、重复或合集名无效")]
    BatchInvalid,
    #[error("批量操作失败，已整体回滚")]
    BatchRolledBack,
    #[error("Skill 合集不存在")]
    BundleNotFound,
    #[error("合集中有成员已发布到部门或企业，不能整组卸载，请逐个处理")]
    #[cfg_attr(feature = "me", allow(dead_code))]
    BundleEnterprisePublished,
    #[error("合集名无效，或成员列表为空、重复、超出上限")]
    BundleRequestInvalid,
    #[error("只有手动合集可以解散")]
    BundleNotManual,
    #[error("所选 Skill 已不存在，不能并入合集")]
    BundleMemberIneligible,
}

impl SkillInstallError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidSource => "SKILL_INSTALL_SOURCE_INVALID",
            Self::InsecureSource => "SKILL_INSTALL_HTTPS_REQUIRED",
            Self::UnsupportedRemoteSource => "SKILL_INSTALL_SOURCE_UNSUPPORTED",
            Self::SourceUnavailable => "SKILL_INSTALL_SOURCE_UNAVAILABLE",
            Self::ArchiveTooLarge => "SKILL_INSTALL_ARCHIVE_TOO_LARGE",
            Self::TooManyFiles => "SKILL_INSTALL_TOO_MANY_FILES",
            Self::FileTooLarge => "SKILL_INSTALL_FILE_TOO_LARGE",
            Self::ExpandedSizeTooLarge => "SKILL_INSTALL_EXPANDED_TOO_LARGE",
            Self::CompressionRatioTooHigh => "SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH",
            Self::UnsafePath => "SKILL_INSTALL_UNSAFE_PATH",
            Self::SymlinkRejected => "SKILL_INSTALL_SYMLINK_REJECTED",
            Self::ManifestMissing => "SKILL_INSTALL_MANIFEST_MISSING",
            Self::ManifestAmbiguous => "SKILL_INSTALL_MANIFEST_AMBIGUOUS",
            Self::CandidateInvalid => "SKILL_INSTALL_CANDIDATE_INVALID",
            Self::SidecarUnavailable => "SKILL_INSTALL_SIDECAR_UNAVAILABLE",
            Self::ScopeUnavailable => "SKILL_INSTALL_SCOPE_UNAVAILABLE",
            Self::SidecarValidationFailed => "SKILL_INSTALL_VALIDATION_FAILED",
            Self::PreviewTokenInvalid => "SKILL_INSTALL_TOKEN_INVALID",
            Self::SourceChanged => "SKILL_INSTALL_SOURCE_CHANGED",
            Self::InvalidSkillName => "SKILL_INSTALL_NAME_INVALID",
            Self::Io(_) => "SKILL_INSTALL_IO_FAILED",
            Self::DownloadFailed => "SKILL_INSTALL_DOWNLOAD_FAILED",
            Self::ReloadFailed => "SKILL_INSTALL_RELOAD_FAILED",
            Self::RegistrySyncFailed => "SKILL_INSTALL_REGISTRY_SYNC_FAILED",
            Self::RollbackFailed => "SKILL_INSTALL_ROLLBACK_FAILED",
            Self::BatchInvalid => "SKILL_INSTALL_BATCH_INVALID",
            Self::BatchRolledBack => "SKILL_INSTALL_BATCH_ROLLED_BACK",
            Self::BundleNotFound => "SKILL_BUNDLE_NOT_FOUND",
            Self::BundleEnterprisePublished => "SKILL_BUNDLE_ENTERPRISE_PUBLISHED",
            Self::BundleRequestInvalid => "SKILL_BUNDLE_REQUEST_INVALID",
            Self::BundleNotManual => "SKILL_BUNDLE_NOT_MANUAL",
            Self::BundleMemberIneligible => "SKILL_BUNDLE_MEMBER_INELIGIBLE",
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::SourceUnavailable
                | Self::SidecarUnavailable
                | Self::ScopeUnavailable
                | Self::Io(_)
                | Self::DownloadFailed
                | Self::ReloadFailed
                | Self::RegistrySyncFailed
                | Self::RollbackFailed
                | Self::BatchRolledBack
        )
    }
}

impl From<std::io::Error> for SkillInstallError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

impl From<ArchiveExtractError> for SkillInstallError {
    fn from(value: ArchiveExtractError) -> Self {
        match value {
            ArchiveExtractError::InvalidArchive => Self::InvalidSource,
            ArchiveExtractError::ArchiveTooLarge => Self::ArchiveTooLarge,
            ArchiveExtractError::TooManyEntries => Self::TooManyFiles,
            ArchiveExtractError::FileTooLarge => Self::FileTooLarge,
            ArchiveExtractError::ExpandedTooLarge => Self::ExpandedSizeTooLarge,
            ArchiveExtractError::CompressionRatioTooHigh => Self::CompressionRatioTooHigh,
            ArchiveExtractError::UnsafePath => Self::UnsafePath,
            ArchiveExtractError::SymlinkRejected => Self::SymlinkRejected,
            ArchiveExtractError::Io(error) => Self::Io(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::SkillInstallError;

    #[test]
    fn stable_error_codes_do_not_drift() {
        let cases = [
            (
                SkillInstallError::InvalidSource,
                "SKILL_INSTALL_SOURCE_INVALID",
            ),
            (
                SkillInstallError::InsecureSource,
                "SKILL_INSTALL_HTTPS_REQUIRED",
            ),
            (
                SkillInstallError::UnsupportedRemoteSource,
                "SKILL_INSTALL_SOURCE_UNSUPPORTED",
            ),
            (
                SkillInstallError::SourceUnavailable,
                "SKILL_INSTALL_SOURCE_UNAVAILABLE",
            ),
            (
                SkillInstallError::PreviewTokenInvalid,
                "SKILL_INSTALL_TOKEN_INVALID",
            ),
            (
                SkillInstallError::SourceChanged,
                "SKILL_INSTALL_SOURCE_CHANGED",
            ),
            (
                SkillInstallError::SidecarValidationFailed,
                "SKILL_INSTALL_VALIDATION_FAILED",
            ),
            (
                SkillInstallError::ScopeUnavailable,
                "SKILL_INSTALL_SCOPE_UNAVAILABLE",
            ),
            (
                SkillInstallError::RegistrySyncFailed,
                "SKILL_INSTALL_REGISTRY_SYNC_FAILED",
            ),
            (
                SkillInstallError::RollbackFailed,
                "SKILL_INSTALL_ROLLBACK_FAILED",
            ),
            (
                SkillInstallError::CompressionRatioTooHigh,
                "SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH",
            ),
            (
                SkillInstallError::SymlinkRejected,
                "SKILL_INSTALL_SYMLINK_REJECTED",
            ),
            (
                SkillInstallError::BatchInvalid,
                "SKILL_INSTALL_BATCH_INVALID",
            ),
            (
                SkillInstallError::BatchRolledBack,
                "SKILL_INSTALL_BATCH_ROLLED_BACK",
            ),
            (SkillInstallError::BundleNotFound, "SKILL_BUNDLE_NOT_FOUND"),
            (
                SkillInstallError::BundleEnterprisePublished,
                "SKILL_BUNDLE_ENTERPRISE_PUBLISHED",
            ),
            (
                SkillInstallError::BundleRequestInvalid,
                "SKILL_BUNDLE_REQUEST_INVALID",
            ),
            (
                SkillInstallError::BundleNotManual,
                "SKILL_BUNDLE_NOT_MANUAL",
            ),
            (
                SkillInstallError::BundleMemberIneligible,
                "SKILL_BUNDLE_MEMBER_INELIGIBLE",
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(error.code(), expected);
        }
    }
}
