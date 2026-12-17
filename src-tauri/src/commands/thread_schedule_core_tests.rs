use super::*;
use crate::task_sched::thread::codes;

#[test]
fn only_store_failures_are_retryable() {
    let store = command_err(ScheduleError::new(SCHEDULE_STORE_FAILED, "busy"));
    assert!(store.retryable);
    let missing = command_err(ScheduleError::new(codes::SCHEDULE_NOT_FOUND, "x"));
    assert!(!missing.retryable);
    assert_eq!(missing.code, codes::SCHEDULE_NOT_FOUND);
}
