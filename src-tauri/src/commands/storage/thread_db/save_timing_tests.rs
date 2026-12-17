use std::time::Duration;

use super::{is_slow, timed, timed_retrying, SAVE_SLOW_WARN_THRESHOLD};

const ONE_MS: Duration = Duration::from_millis(1);

fn sqlite_error(code: std::os::raw::c_int) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None)
}

#[test]
fn slow_only_when_strictly_above_threshold() {
    assert!(!is_slow(Duration::ZERO));
    assert!(!is_slow(SAVE_SLOW_WARN_THRESHOLD - ONE_MS));
    assert!(!is_slow(SAVE_SLOW_WARN_THRESHOLD));
    assert!(is_slow(SAVE_SLOW_WARN_THRESHOLD + ONE_MS));
}

#[test]
fn timed_passes_results_through() {
    assert_eq!(timed("save", "t", 1, || Ok(7)).unwrap(), 7);
    let err = timed::<()>("save", "t", 1, || {
        Err(sqlite_error(rusqlite::ffi::SQLITE_FULL))
    });
    assert_eq!(
        err.unwrap_err().sqlite_error_code(),
        Some(rusqlite::ErrorCode::DiskFull)
    );
}

#[test]
fn timed_retrying_keeps_busy_error_for_the_caller() {
    assert_eq!(
        timed_retrying("patch", "t", 2, || Ok("saved")).unwrap(),
        "saved"
    );
    let err = timed_retrying::<()>("patch", "t", 2, || {
        Err(sqlite_error(rusqlite::ffi::SQLITE_BUSY))
    });
    assert!(crate::storage::db::busy::is_busy(&err.unwrap_err()));
}
