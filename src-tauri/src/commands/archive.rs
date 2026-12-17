//! 归档的 specta 类型注册（只在 codegen 下编，瘦身 G5）；错误码、载荷与前置校验在 [`super::archive_core`]。

use super::archive_core::{
    ThreadArchiveChangeKind, ThreadArchiveChangedPayload, WorkspaceArchiveChangedPayload,
};

/// 命令签名带不出来的事件载荷类型，由 `codegen::export_command_bindings` 一行接入。
pub(crate) fn register_specta_types(
    builder: tauri_specta::Builder<tauri::Wry>,
) -> tauri_specta::Builder<tauri::Wry> {
    builder
        .typ::<WorkspaceArchiveChangedPayload>()
        .typ::<ThreadArchiveChangedPayload>()
        .typ::<ThreadArchiveChangeKind>()
        .typ::<crate::commands::workspace_core::relocate::WorkspaceRelocatedPayload>()
}
