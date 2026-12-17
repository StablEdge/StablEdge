//! 异步门面的纯终端宿主实现（方案 C 第 2 步，`gui` 特性关闭时启用）。
//!
//! 与 `facade.rs`（转调 `tauri::async_runtime`）对外签名一致：调用点照旧写
//! `crate::runtime::spawn_background` / `spawn_blocking` / `block_on` / `JoinHandle`。
//! 内部换成宿主自持的静态 Tokio runtime（多线程、开全部驱动），首次使用时懒建，
//! 和 tauri 的全局 runtime 一样不依赖调用线程有没有 local runtime。

use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;
use std::task::{Context, Poll};

static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

fn runtime() -> &'static tokio::runtime::Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("stabledge-host-rt")
            .build()
            .expect("stabledge-host: failed to build the tokio runtime")
    })
}

/// 后台任务句柄：和 `tauri::async_runtime::JoinHandle` 同形（`abort` / `inner` / `.await`），
/// `.await` 得到 `Result<T, tokio::task::JoinError>`。
#[derive(Debug)]
pub struct JoinHandle<T>(tokio::task::JoinHandle<T>);

impl<T> JoinHandle<T> {
    /// 底层 Tokio 句柄。
    pub fn inner(&self) -> &tokio::task::JoinHandle<T> {
        &self.0
    }

    /// 中止任务。
    pub fn abort(&self) {
        self.0.abort();
    }
}

impl<T> Future for JoinHandle<T> {
    type Output = Result<T, tokio::task::JoinError>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(cx)
    }
}

/// 后台任务统一 spawn 入口（落在宿主自持的 runtime 上）。
pub fn spawn_background<F>(task: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    JoinHandle(runtime().spawn(task))
}

/// 阻塞任务入口。
pub fn spawn_blocking<F, R>(task: F) -> JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    JoinHandle(runtime().spawn_blocking(task))
}

/// 在宿主 runtime 上同步跑完一个 future。
pub fn block_on<F: Future>(task: F) -> F::Output {
    runtime().block_on(task)
}
