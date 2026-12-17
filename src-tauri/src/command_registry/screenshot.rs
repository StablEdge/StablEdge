//! `screenshot` 领域命令注册（覆盖 `screenshot`：输入框截图的设置、会话与框选窗口）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! screenshot_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::screenshot::screenshot_settings_get,
            crate::commands::screenshot::screenshot_settings_set,
            crate::commands::screenshot::screenshot_hotkey_suspend,
            crate::commands::screenshot::screenshot_start,
            crate::commands::screenshot::screenshot_result_take,
            crate::commands::screenshot::screenshot_overlay_bootstrap,
            crate::commands::screenshot::screenshot_overlay_frame,
            crate::commands::screenshot::screenshot_overlay_ready,
            crate::commands::screenshot::screenshot_overlay_claim,
            crate::commands::screenshot::screenshot_overlay_commit,
            crate::commands::screenshot::screenshot_overlay_cancel,
        ] $($rest!),*)
    };
}
