//! 取消宿主侧的登录等待（0.4.7 P8 H6，命令 `cli_catalog_login_cancel`）：每个条目同时只有一个
//! 登录流程（`auth::begin_login`），这里按条目 id 记一个取消信号。
//!
//! - 设备码：停止后台 `poll`（`run_oneshot` 的子进程随等待一起结束）；
//! - 可见终端：只停止等待，关不了用户的窗口（`visible_terminal` 不设 `kill_on_drop`）；
//! - 取消后照常结束登录（放开占位、重新查一次状态并广播），没有在等的登录时什么都不做。
//!
//! 信号用 `Notify::notify_one`：取消先于等待到达时留一个许可，等待一开始就结束，不会漏掉。

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use tokio::sync::Notify;

static WAITERS: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> = LazyLock::new(Mutex::default);

fn waiters() -> MutexGuard<'static, HashMap<String, Arc<Notify>>> {
    WAITERS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 登记一个开始等待的登录，返回它要一起等的取消信号。
pub fn arm(catalog_id: &str) -> Arc<Notify> {
    let signal = Arc::new(Notify::new());
    waiters().insert(catalog_id.to_owned(), Arc::clone(&signal));
    signal
}

/// 等待结束（成功、失败、超时或已取消）：去掉登记。
pub fn disarm(catalog_id: &str) {
    waiters().remove(catalog_id);
}

/// 取消这个条目正在进行的等待；没有在等的返回 `false`。
pub fn cancel(catalog_id: &str) -> bool {
    match waiters().remove(catalog_id) {
        Some(signal) => {
            signal.notify_one();
            true
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancel_before_wait_still_ends_the_wait() {
        let id = "login-cancel-test-early";
        let signal = arm(id);
        assert!(cancel(id));
        assert!(!cancel(id), "取消一次后登记就没了");
        tokio::time::timeout(std::time::Duration::from_secs(1), signal.notified())
            .await
            .expect("先到的取消留了许可");
    }

    #[test]
    fn cancel_without_login_is_a_no_op() {
        let id = "login-cancel-test-none";
        assert!(!cancel(id));
        let _signal = arm(id);
        disarm(id);
        assert!(!cancel(id));
    }
}
