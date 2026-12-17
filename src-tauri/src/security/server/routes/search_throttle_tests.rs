use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

const CAP: usize = 2;
const REQUESTS: usize = 6;
const WORK: Duration = Duration::from_millis(40);

#[tokio::test]
async fn concurrent_searches_are_capped_and_all_complete() {
    let permits = Arc::new(Semaphore::new(CAP));
    let running = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let tasks: Vec<_> = (0..REQUESTS)
        .map(|index| {
            let (permits, running, peak) = (permits.clone(), running.clone(), peak.clone());
            tokio::spawn(async move {
                queued_on(&permits, async {
                    let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(now, Ordering::SeqCst);
                    tokio::time::sleep(WORK).await;
                    running.fetch_sub(1, Ordering::SeqCst);
                    index
                })
                .await
            })
        })
        .collect();
    for (index, task) in tasks.into_iter().enumerate() {
        // 超出上限的只排队，最终都完成。
        assert_eq!(task.await.unwrap(), index);
    }
    assert_eq!(peak.load(Ordering::SeqCst), CAP);
    assert_eq!(permits.available_permits(), CAP);
}

/// 排队时间计入调用方的总超时：外层超时到了，排队中的请求按超时结束并让出位置。
#[tokio::test]
async fn queue_wait_counts_toward_outer_timeout() {
    let permits = Semaphore::new(1);
    let holder = permits.acquire().await.unwrap();
    let waited = tokio::time::timeout(WORK, queued_on(&permits, async { "ran" })).await;
    assert!(
        waited.is_err(),
        "queued work must not run while permit is held"
    );
    drop(holder);
    let ran = tokio::time::timeout(WORK, queued_on(&permits, async { "ran" })).await;
    assert_eq!(ran, Ok("ran"));
}
