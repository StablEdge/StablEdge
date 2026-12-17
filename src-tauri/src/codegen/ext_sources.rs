//! 本地 CLI 与外部任务来源（0.4.7 CLI 线）、侧栏分组（0.4.7）、手机随行宿主投影（齐5）等只出现在
//! 事件 payload 里的类型登记，从 `codegen.rs` 拆出守行数基线。
//!
//! 命令名单不在这里：`codegen.rs` 从 `command_registry::specta_commands()` 取，和运行时
//! `generate_handler!` 是同一条领域宏链，只写一份。命令计数仍记在
//! `codegen::REGISTERED_COMMAND_COUNT`（明细在它的注释里）。
//! - 手机随行宿主投影（齐5）的事件 payload 由 `mobile::events::register_specta_types` 登记。

use tauri_specta::Builder;

/// 只出现在事件 payload 里、命令签名带不出来的类型。
pub(super) fn register_specta_types(builder: Builder<tauri::Wry>) -> Builder<tauri::Wry> {
    let builder = builder
        .typ::<crate::cli::types::CliCatalogChangedPayload>()
        .typ::<crate::cli::catalog::types::CliAuthStatus>()
        .typ::<crate::issues::platform::ext_decide_events::IssueExtDecisionChangedPayload>()
        .typ::<crate::screenshot::ScreenshotEvent>()
        .typ::<crate::folders_core::FoldersChangedPayload>()
        .typ::<crate::channel::notify_events::ChannelPeerPendingPayload>()
        .typ::<crate::channel::notify_events::ChannelInboundPayload>()
        // 0.4.7 管道 4c：sidecar 崩溃自动重启的事件 payload。
        .typ::<crate::ipc::payloads::SidecarRestartingPayload>();
    crate::mobile::events::register_specta_types(builder)
}
