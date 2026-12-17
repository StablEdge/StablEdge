//! 异步门面（方案 C 第 1a 步）。
//!
//! 只有 runtime 模块（`runtime.rs` 与 `runtime/` 目录）直接引用 `tauri::async_runtime`，
//! 其余调用点一律经 `crate::runtime` 转出的这几项（`spawn_background` / `spawn_blocking` /
//! `block_on` / `JoinHandle`）。第 2 步把门面内部换成宿主自持的 Tokio runtime，调用点不再改。

use std::future::Future;

/// 后台任务句柄（与 `tauri::async_runtime::JoinHandle` 同一类型）。
pub type JoinHandle<T> = tauri::async_runtime::JoinHandle<T>;

/// setup 阶段及同步上下文的后台任务统一 spawn 入口。
///
/// 任何调用者都不应该直接 `tokio::spawn(...)`，否则在非 Tokio runtime
/// 上下文下会 panic。详见 `crate::runtime` 模块级注释。
///
/// 返回 `JoinHandle`；调用方若不需要 join，丢弃即可（和直接调
/// `tauri::async_runtime::spawn` 行为完全一致）。
pub fn spawn_background<F>(task: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    tauri::async_runtime::spawn(task)
}

/// 阻塞任务入口（转调 `tauri::async_runtime::spawn_blocking`，行为不变）。
pub fn spawn_blocking<F, R>(task: F) -> JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
}

/// 在宿主 runtime 上同步跑完一个 future（转调 `tauri::async_runtime::block_on`，行为不变）。
pub fn block_on<F: Future>(task: F) -> F::Output {
    tauri::async_runtime::block_on(task)
}
