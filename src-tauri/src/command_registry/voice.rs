//! `voice` 领域命令注册（覆盖 `voice_input`：输入框听写及其可用性查询）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! voice_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::voice_input::voice_input_start,
            crate::commands::voice_input::voice_input_stop,
            crate::commands::voice_input::voice_input_cancel,
            crate::commands::voice_input::voice_input_activity,
            crate::commands::voice_input::capability::voice_asr_capability,
        ] $($rest!),*)
    };
}
