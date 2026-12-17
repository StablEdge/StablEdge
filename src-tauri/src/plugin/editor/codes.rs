//! 插件编辑器错误码：bridge 层与 Tauri 命令共用 registry 生成的常量。

use crate::plugin::generated_workspace_protocol::errors;
use crate::plugin::workspace::PluginEditorError;

/// 宿主拒绝打开 / 读取该路径（未授权、远程或不是普通文件）。
pub const PLUGIN_EDITOR_PATH_DENIED: &str = "PLUGIN_EDITOR_PATH_DENIED";

/// 编辑器专属错误的码；`Workspace` 变体交给通用的 workspace 映射，返回 `None`。
pub fn editor_error_code(error: &PluginEditorError) -> Option<&'static str> {
    match error {
        PluginEditorError::Unavailable => Some(errors::PLUGIN_EDITOR_UNAVAILABLE),
        PluginEditorError::ExtensionNotDeclared => {
            Some(errors::PLUGIN_EDITOR_EXTENSION_NOT_DECLARED)
        }
        PluginEditorError::DocumentUnsupported => Some(errors::PLUGIN_EDITOR_DOCUMENT_UNSUPPORTED),
        PluginEditorError::PathDenied => Some(PLUGIN_EDITOR_PATH_DENIED),
        PluginEditorError::WriteDenied => Some(errors::PLUGIN_EDITOR_WRITE_DENIED),
        PluginEditorError::WriteConflict => Some(errors::PLUGIN_EDITOR_WRITE_CONFLICT),
        PluginEditorError::Workspace(_) => None,
    }
}
