//! 窗口路由段。对应 `WebviewUrl::App(format!("/<route>..."))` 的路径段。
//!
//! 与前端 `src/generated/ipc_constants.ts` 中 `WINDOW_ROUTE.*` 一一对应；前端
//! `App.tsx` 基于 `window.location.pathname` 分流时也必须引用这里。

/// codegen 枚举源。规则同 `events::ALL`。
pub const ALL: &[(&str, &str)] = &[];
