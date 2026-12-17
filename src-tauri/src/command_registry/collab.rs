//! `collab` 领域命令注册（覆盖 `colleague_share`：@同事转发）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。
//! 同事转发经 UB 中转，只属于团队版：每条都带 `#[cfg(not(feature = "me"))]`（StablEdge Me D12）。

macro_rules! collab_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_create,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_list,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_get,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_reply,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_mark,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_agent_request_status,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_summary,
            #[cfg(not(feature = "me"))]
            crate::commands::colleague_share::colleague_share_intake_submit,
        ] $($rest!),*)
    };
}
