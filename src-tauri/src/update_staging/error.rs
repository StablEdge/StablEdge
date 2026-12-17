//! 后台下载、安装已下载包的失败原因，以及到命令错误的映射。

use crate::commands::error::SerializableError;

use super::codes;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum StagingError {
    NotConfigured,
    /// 已有一次下载在进行，或安装包已交给安装器。
    InProgress,
    /// 更新服务器现在没有可用更新，或者版本号不能用来拼文件名。
    NoUpdate,
    /// 更新服务器给出的版本不是界面要的那个。
    VersionChanged {
        expected_version: String,
        found_version: String,
    },
    /// 查询、下载或验签失败；带底层错误文本。
    Download(String),
    UnsupportedPackage,
    /// 缓存目录取不到或写不进去；带底层错误文本。
    Write(String),
    /// 要安装的版本没有下载好，或者磁盘上的文件已经不是下载时那一份。
    NotStaged,
    /// 安装器进程启动失败；带底层错误文本。
    Launch(String),
}

impl StagingError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => codes::UPDATE_STAGING_NOT_CONFIGURED,
            Self::InProgress => codes::UPDATE_STAGING_IN_PROGRESS,
            Self::NoUpdate | Self::VersionChanged { .. } => {
                codes::UPDATE_STAGING_VERSION_UNAVAILABLE
            }
            Self::Download(_) => codes::UPDATE_STAGING_DOWNLOAD_FAILED,
            Self::UnsupportedPackage => codes::UPDATE_STAGING_PACKAGE_UNSUPPORTED,
            Self::Write(_) => codes::UPDATE_STAGING_WRITE_FAILED,
            Self::NotStaged => codes::UPDATE_STAGED_NOT_FOUND,
            Self::Launch(_) => codes::UPDATE_STAGED_LAUNCH_FAILED,
        }
    }

    /// 原样再调一次有没有可能成功。版本对不上、包形态不支持这类要先重新检查更新，不算。
    pub(crate) fn retryable(&self) -> bool {
        matches!(self, Self::InProgress | Self::Download(_) | Self::Write(_))
    }

    fn message(&self) -> String {
        match self {
            Self::NotConfigured => "当前构建没有配置更新通道".to_owned(),
            Self::InProgress => "更新安装包正在下载或安装".to_owned(),
            Self::NoUpdate => "更新服务器当前没有可用的新版本".to_owned(),
            Self::VersionChanged {
                expected_version,
                found_version,
            } => format!("更新服务器当前给出的版本是 {found_version}，不是 {expected_version}"),
            Self::Download(detail) => format!("下载更新安装包失败: {detail}"),
            Self::UnsupportedPackage => "更新包不是可直接运行的安装包".to_owned(),
            Self::Write(detail) => format!("保存更新安装包失败: {detail}"),
            Self::NotStaged => "这个版本的更新安装包没有下载好或已不可用，需要重新下载".to_owned(),
            Self::Launch(detail) => format!("启动更新安装器失败: {detail}"),
        }
    }
}

impl From<StagingError> for SerializableError {
    fn from(error: StagingError) -> Self {
        let message = error.message();
        if error.retryable() {
            Self::retryable(error.code(), message)
        } else {
            Self::new(error.code(), message)
        }
    }
}
