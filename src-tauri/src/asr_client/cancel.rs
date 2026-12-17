//! 转写的取消标志（从 types.rs 拆出，行为不变）。

use super::constants::CANCEL_CHECK_INTERVAL;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// 取消标志：任何线程都可以 `cancel()`，转写流程在每个等待点检查。
#[derive(Debug, Clone, Default)]
pub struct AsrCancel(Arc<AtomicBool>);

impl AsrCancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    /// 直到被取消才返回。
    pub async fn cancelled(&self) {
        while !self.is_cancelled() {
            tokio::time::sleep(CANCEL_CHECK_INTERVAL).await;
        }
    }
}
