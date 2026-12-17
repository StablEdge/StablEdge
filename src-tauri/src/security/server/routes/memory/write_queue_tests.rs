use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

const LONG_WAIT: Duration = Duration::from_secs(5);
const SHORT_WAIT: Duration = Duration::from_millis(30);

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_writes_run_one_at_a_time() {
    let queue = Arc::new(WriteQueue::start(64));
    let in_flight = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let mut tasks = Vec::new();
    for index in 0..50usize {
        let (queue, in_flight, peak) = (queue.clone(), in_flight.clone(), peak.clone());
        tasks.push(tokio::spawn(async move {
            queue
                .submit(LONG_WAIT, move || {
                    let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(now, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(1));
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                    index
                })
                .await
        }));
    }
    let mut seen = Vec::new();
    for task in tasks {
        seen.push(task.await.unwrap().expect("queued write runs"));
    }
    seen.sort_unstable();
    assert_eq!(seen, (0..50).collect::<Vec<_>>());
    assert_eq!(peak.load(Ordering::SeqCst), 1, "writes must never overlap");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn job_past_its_deadline_is_skipped_not_run() {
    let queue = Arc::new(WriteQueue::start(8));
    let blocker = {
        let queue = queue.clone();
        tokio::spawn(async move {
            queue
                .submit(LONG_WAIT, || std::thread::sleep(Duration::from_millis(200)))
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(20)).await;
    let ran = Arc::new(AtomicBool::new(false));
    let flag = ran.clone();
    let late = queue
        .submit(SHORT_WAIT, move || flag.store(true, Ordering::SeqCst))
        .await;
    assert_eq!(late, Err(QueueError::Busy));
    assert!(blocker.await.unwrap().is_ok());
    assert!(
        !ran.load(Ordering::SeqCst),
        "expired write must not execute"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_queue_reports_busy() {
    let queue = Arc::new(WriteQueue::start(1));
    let (started_tx, started_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let first = {
        let queue = queue.clone();
        tokio::spawn(async move {
            queue
                .submit(LONG_WAIT, move || {
                    started_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                })
                .await
        })
    };
    tokio::task::spawn_blocking(move || started_rx.recv().unwrap())
        .await
        .unwrap();
    let second = {
        let queue = queue.clone();
        tokio::spawn(async move { queue.submit(LONG_WAIT, || ()).await })
    };
    while queue.queued() < 1 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(queue.submit(SHORT_WAIT, || ()).await, Err(QueueError::Busy));
    release_tx.send(()).unwrap();
    assert!(first.await.unwrap().is_ok());
    assert!(second.await.unwrap().is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn panicking_job_is_lost_and_queue_keeps_working() {
    let queue = WriteQueue::start(4);
    let lost = queue
        .submit(LONG_WAIT, || -> usize { panic!("boom") })
        .await;
    assert_eq!(lost, Err(QueueError::Lost));
    assert_eq!(queue.submit(LONG_WAIT, || 7).await, Ok(7));
}
