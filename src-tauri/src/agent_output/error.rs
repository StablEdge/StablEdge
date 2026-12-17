use super::constants::codes;

#[derive(Debug, thiserror::Error)]
pub enum AgentOutputError {
    #[error("数据库操作失败: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("文件操作失败: {0}")]
    Io(#[from] std::io::Error),
    #[error("旧产物清单导入失败: {0}")]
    Manifest(String),
    #[error("参数校验失败: {0}")]
    Validation(String),
    /// 消息不带路径：调用方手里有原路径，宿主日志只记摘要。
    #[error("path 指向的文件不存在")]
    PathNotFound,
    #[error("path 指向目录，请登记其中的具体文件")]
    PathIsDirectory,
}

impl AgentOutputError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Database(_) => codes::DB_FAILED,
            Self::Io(_) => codes::IO_FAILED,
            Self::Manifest(_) => codes::MANIFEST_IMPORT_FAILED,
            Self::Validation(_) => codes::VALIDATION_FAILED,
            Self::PathNotFound => codes::PATH_NOT_FOUND,
            Self::PathIsDirectory => codes::PATH_IS_DIRECTORY,
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(self, Self::Database(_) | Self::Io(_))
    }
}
