//! 侧栏分组的数据形状与错误。输出类型走 specta codegen（图形版）且字段是 snake_case，终端桥
//! 直接把同一份序列化结果当 `result`，两边看到的字段名一致。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::codes;
use crate::commands::error::SerializableError;

/// 一个分组。`position` 是项目内的排序（越小越靠前），置顶的整体排在未置顶前面。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct SidebarFolder {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub pinned: bool,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 一条对话归在哪个分组。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FolderAssignment {
    pub thread_id: String,
    pub folder_id: String,
}

/// 一个项目的分组与归属：`folders` 已按显示顺序（置顶在前、再按 `position`）排好；`assignments`
/// 只含对话仍在这个项目里的归属。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FolderSnapshot {
    pub workspace_id: String,
    pub folders: Vec<SidebarFolder>,
    pub assignments: Vec<FolderAssignment>,
}

/// 新建分组的入参；`icon` / `color` 缺省或不在键表里时用默认值。
#[derive(Debug, Clone, Default)]
pub struct FolderCreate {
    pub workspace_id: String,
    pub name: String,
    pub icon: Option<String>,
    pub color: Option<String>,
}

/// 改分组：只改给了的字段；`icon` / `color` 不在键表里时忽略（保持原值），名字 trim 后为空报错。
#[derive(Debug, Clone, Default)]
pub struct FolderPatch {
    pub name: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub pinned: Option<bool>,
}

/// 旧 localStorage（`se_sidebar_folders_v1`）里的一个分组，前端按项目展开、带上归在它下面的对话。
/// 数组顺序就是旧数据里的顺序，导入后按这个顺序排。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FolderImportEntry {
    pub workspace_id: String,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub thread_ids: Vec<String>,
}

/// 导入结果：新写入的分组数；已导入过回 0。
#[derive(Debug, Clone, Serialize, Type)]
pub struct FolderImportResult {
    pub imported: u32,
}

/// `folders_changed` 的载荷：这个项目的分组或归属变了，订阅方按项目重拉。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FoldersChangedPayload {
    pub workspace_id: String,
}

/// 「不存在」指的是哪一样。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Missing {
    Folder,
    Workspace,
    Thread,
}

/// 分组操作的失败。图形版命令经 [`FolderError::into_command_error`] 转成统一错误形状。
#[derive(Debug, Clone)]
pub enum FolderError {
    NameInvalid,
    LimitExceeded,
    NotFound(Missing),
    ThreadNotInProject,
    ReorderMismatch,
    ImportFailed(String),
    Storage(String),
    /// 宿主还没就绪（上下文或 `AppState` 未注册）。
    NotReady(String),
    /// 账号作用域校验没过（切换中、token 过期、维护期）：原样带出 `scope_guard` 的错误。
    Scope(SerializableError),
}

impl FolderError {
    /// 稳定错误码（§94；作用域错误沿用 `scope_guard` 的码）。
    pub fn code(&self) -> &str {
        match self {
            Self::NameInvalid => codes::FOLDER_NAME_INVALID,
            Self::LimitExceeded => codes::FOLDER_LIMIT_EXCEEDED,
            Self::NotFound(_) => codes::FOLDER_NOT_FOUND,
            Self::ThreadNotInProject => codes::FOLDER_THREAD_NOT_IN_PROJECT,
            Self::ReorderMismatch => codes::FOLDER_REORDER_MISMATCH,
            Self::ImportFailed(_) => codes::FOLDER_IMPORT_FAILED,
            Self::Storage(_) | Self::NotReady(_) => codes::FOLDER_STORAGE_FAILED,
            Self::Scope(error) => &error.code,
        }
    }

    fn message(&self) -> String {
        match self {
            Self::NotFound(missing) => format!("{missing:?} not found"),
            Self::ImportFailed(detail) | Self::Storage(detail) | Self::NotReady(detail) => {
                detail.clone()
            }
            Self::Scope(error) => error.message.clone(),
            other => format!("{other:?}"),
        }
    }

    pub fn into_command_error(self) -> SerializableError {
        match self {
            Self::Scope(error) => error,
            Self::Storage(_) | Self::NotReady(_) => {
                SerializableError::retryable(self.code().to_owned(), self.message())
            }
            other => SerializableError::new(other.code().to_owned(), other.message()),
        }
    }
}

impl From<rusqlite::Error> for FolderError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Storage(error.to_string())
    }
}
