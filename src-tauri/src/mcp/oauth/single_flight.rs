//! 单飞锁：同一服务器同一时刻只有一个刷新。拿到锁后调用方先重读钥匙串，发现别人已经刷新过就直接用，
//! 不再发请求（见 `service_oauth_refresh::refresh_locked`）。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

#[derive(Default)]
pub struct SingleFlight {
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl SingleFlight {
    pub async fn lock(&self, key: &str) -> OwnedMutexGuard<()> {
        let lock = self
            .locks
            .lock()
            .expect("oauth single-flight lock poisoned")
            .entry(key.to_owned())
            .or_default()
            .clone();
        lock.lock_owned().await
    }

    /// 服务器删除 / 登出后丢掉它的锁（正在用的持有者不受影响）。
    pub fn forget(&self, key: &str) {
        self.locks
            .lock()
            .expect("oauth single-flight lock poisoned")
            .remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    /// 8 个并发「刷新」：拿锁后先看版本号是否已被别人推进，只有第一个真正干活。
    #[tokio::test]
    async fn concurrent_refreshes_run_the_work_once() {
        let flight = Arc::new(SingleFlight::default());
        let version = Arc::new(AtomicU32::new(0));
        let work_runs = Arc::new(AtomicU32::new(0));
        let mut tasks = Vec::new();
        for _ in 0..8 {
            let (flight, version, work_runs) = (flight.clone(), version.clone(), work_runs.clone());
            tasks.push(tokio::spawn(async move {
                let seen = version.load(Ordering::SeqCst);
                let _guard = flight.lock("srv-1").await;
                if version.load(Ordering::SeqCst) != seen {
                    return;
                }
                work_runs.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(20)).await;
                version.fetch_add(1, Ordering::SeqCst);
            }));
        }
        for task in tasks {
            task.await.unwrap();
        }
        assert_eq!(work_runs.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn different_servers_do_not_block_each_other() {
        let flight = SingleFlight::default();
        let _a = flight.lock("a").await;
        let b = tokio::time::timeout(Duration::from_millis(200), flight.lock("b")).await;
        assert!(b.is_ok());
        flight.forget("a");
        let again = tokio::time::timeout(Duration::from_millis(200), flight.lock("a")).await;
        assert!(again.is_ok(), "a forgotten key gets a fresh lock");
    }
}
