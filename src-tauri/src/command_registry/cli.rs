//! `cli` 领域命令注册（覆盖 `cli`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! cli_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            // cli 域（能力页 CLI 标签，8 条命令；cli_list_available 给 F17「已装载 › 全部」）
            crate::commands::cli::cli_list,
            crate::commands::cli::cli_list_available,
            crate::commands::cli::cli_scan,
            crate::commands::cli::cli_add,
            crate::commands::cli::cli_update,
            crate::commands::cli::cli_set_enabled,
            crate::commands::cli::cli_remove,
            crate::commands::cli::cli_redetect,
            // 推荐目录（0.4.7 P2 / P8，6 条命令）：一键安装官方 CLI、登录、取消登录等待与登录状态
            crate::commands::cli_catalog::cli_catalog_list,
            crate::commands::cli_catalog::cli_catalog_plan,
            crate::commands::cli_catalog::cli_catalog_install,
            crate::commands::cli_catalog::cli_catalog_status,
            crate::commands::cli_catalog::cli_catalog_login,
            crate::commands::cli_catalog::cli_catalog_login_cancel,
        ] $($rest!),*)
    };
}
