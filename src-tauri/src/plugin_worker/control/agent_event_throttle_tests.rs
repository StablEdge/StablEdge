//! 节流：窗口内超限丢弃并计数，下一条放行的事件报出丢弃数；窗口过后重新计数；
//! Worker 之间互不影响；表满时腾位置。

use std::time::Instant;

use super::*;

const PLUGIN: &str = "com.example.events";
const WORKER: &str = "main";
const OTHER_WORKER: &str = "sync";

fn fill(throttle: &AgentEventThrottle, worker: &str, now: Instant) {
    for _ in 0..AGENT_EVENT_MAX_PER_WINDOW {
        assert_eq!(throttle.admit(PLUGIN, worker, now), Some(0));
    }
}

#[test]
fn over_limit_events_are_dropped_and_reported_with_the_next_one() {
    let throttle = AgentEventThrottle::default();
    let start = Instant::now();
    fill(&throttle, WORKER, start);
    assert_eq!(throttle.admit(PLUGIN, WORKER, start), None);
    assert_eq!(throttle.admit(PLUGIN, WORKER, start), None);
    let next_window = start + AGENT_EVENT_WINDOW;
    assert_eq!(throttle.admit(PLUGIN, WORKER, next_window), Some(2));
    assert_eq!(throttle.admit(PLUGIN, WORKER, next_window), Some(0));
}

#[test]
fn workers_are_throttled_separately() {
    let throttle = AgentEventThrottle::default();
    let now = Instant::now();
    fill(&throttle, WORKER, now);
    assert_eq!(throttle.admit(PLUGIN, WORKER, now), None);
    assert_eq!(throttle.admit(PLUGIN, OTHER_WORKER, now), Some(0));
}

#[test]
fn busy_drops_are_reported_with_the_next_event() {
    let throttle = AgentEventThrottle::default();
    let now = Instant::now();
    assert_eq!(throttle.admit(PLUGIN, WORKER, now), Some(0));
    throttle.record_drop(PLUGIN, WORKER);
    assert_eq!(throttle.admit(PLUGIN, WORKER, now), Some(1));
}

#[test]
fn full_table_still_admits_a_new_worker() {
    let throttle = AgentEventThrottle::default();
    let now = Instant::now();
    for index in 0..MAX_AGENT_EVENT_WORKERS {
        throttle.admit(PLUGIN, &format!("worker-{index}"), now);
    }
    assert_eq!(throttle.admit(PLUGIN, WORKER, now), Some(0));
    let size = throttle.inner.lock().unwrap().len();
    assert!(size <= MAX_AGENT_EVENT_WORKERS, "{size}");
}
