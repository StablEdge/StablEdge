//! 插件编辑器 surface 的请求 / 会话类型（`plugin_editor_open`）。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::PluginWorkspaceBlobRef;
pub use crate::plugin::editor::write::DocumentFingerprint;
use crate::plugin::manifest::PluginEditorMode;

/// 前端只提交插件、编辑器和标签绑定的文件路径；路径由宿主经 fs_guard 校验后读盘，
/// 插件侧永远拿不到路径本身。
#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginEditorOpenRequest {
    pub plugin_id: String,
    pub editor_id: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginEditorSession {
    pub plugin_id: String,
    pub editor_id: String,
    /// 编辑器挂载的 workspace id（storage / blob 都按它隔离）。
    pub workspace_id: String,
    pub instance_id: String,
    pub nonce: String,
    pub url: String,
    pub bridge_version: String,
    pub title: String,
    pub mode: PluginEditorMode,
    /// 宿主读盘后写入的文档 blob；会话关闭时随之删除。
    pub document: PluginWorkspaceBlobRef,
    /// 仅文件名（不含目录），用于插件展示。
    pub display_name: String,
    pub expires_at: i64,
}

/// 宿主已读好的文档；由 `plugin::editor` 负责路径校验与读盘。
#[derive(Debug, Clone)]
pub struct PluginEditorDocumentInput<'a> {
    /// fs_guard 校验后的规范化本地路径；只存宿主侧，不下发插件。
    pub path: std::path::PathBuf,
    pub bytes: &'a [u8],
    pub display_name: &'a str,
    /// 读盘时的指纹；写回前用它判断文件是否被别处改过。
    pub fingerprint: DocumentFingerprint,
}

/// `plugin_editor_save`：插件经 bridge `editor.save_document` 分片提交新内容。
/// 只带实例 id，不带路径：写回目标永远是打开时绑定的文件。
#[derive(Debug, Clone, Deserialize, Type)]
pub struct PluginEditorSaveRequest {
    pub instance_id: String,
    pub chunk_base64: String,
    pub last: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginEditorSaveResult {
    /// `last=false` 时为 false（只是暂存了分片）；写盘成功后为 true。
    pub saved: bool,
    /// 已暂存（未写盘）或已写入的总字节数。
    pub size_bytes: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum PluginEditorError {
    /// 插件未启用、编辑器未声明或其 workspace 不可用。
    #[error("plugin editor is unavailable")]
    Unavailable,
    #[error("file extension is not declared by the plugin editor")]
    ExtensionNotDeclared,
    /// 文件不是宿主可安全交给插件的格式（非 UTF-8 文本且不在 blob 媒体白名单里）。
    #[error("document type is not supported by plugin editors")]
    DocumentUnsupported,
    /// 路径未通过 fs_guard、远程路径或不是普通文件。
    #[error("document path is not accessible")]
    PathDenied,
    /// 编辑器是只读模式、未获 `editor.write_document` 授权或不是编辑器实例。
    #[error("plugin editor is not allowed to write this document")]
    WriteDenied,
    /// 文件自打开（或上次写回）后被别处改过，拒绝覆盖。
    #[error("document changed on disk since it was opened")]
    WriteConflict,
    #[error(transparent)]
    Workspace(#[from] super::PluginWorkspaceError),
}

/// 编辑器会话持有的文档 blob 与绑定文件，关闭或过期后删除 blob，避免反复打开撑满插件配额。
#[derive(Debug, Clone)]
pub(super) struct EditorDocumentRecord {
    pub plugin_id: String,
    pub workspace_id: String,
    pub blob_id: String,
    /// 写回只按它定位文件；插件永远不能指定路径。
    pub path: std::path::PathBuf,
    pub mode: PluginEditorMode,
    pub fingerprint: DocumentFingerprint,
    /// 写回分片暂存；`last=true` 时取出落盘。
    pub pending: Vec<u8>,
}
