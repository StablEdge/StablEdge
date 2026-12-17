//! `me_core` 领域命令注册（本地模型核心，StablEdge Me D3b；两个形态都注册）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! me_core_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::me_core::commands::me_core_status,
            crate::me_core::commands::me_core_restart,
            crate::me_core::commands::me_core_key_set,
            crate::me_core::commands::me_core_key_delete,
            crate::me_core::commands::me_core_config_request,
            crate::me_core::commands::me_key_origins_list,
            crate::me_core::commands::me_key_origins_trust,
            crate::me_core::commands::me_key_origins_untrust,
        ] $($rest!),*)
    };
}
