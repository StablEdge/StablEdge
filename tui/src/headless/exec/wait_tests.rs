use serde_json::json;

use super::*;

fn ended(end: Value) -> TurnResult {
    let mut result = TurnResult::default();
    result.finish(&end);
    result
}

#[test]
fn completed_exits_zero_and_failures_by_category() {
    assert_eq!(exit_code(&ended(json!({})), None), exit::EXIT_SUCCESS);
    let quota = ended(json!({"outcome": "failed", "code": "QUOTA_EXHAUSTED"}));
    assert_eq!(exit_code(&quota, None), exit::EXIT_QUOTA);
    let other = ended(json!({"outcome": "failed", "error": "boom"}));
    assert_eq!(exit_code(&other, None), exit::EXIT_FAILED);
}

#[test]
fn aborts_win_over_the_outcome() {
    let done = ended(json!({}));
    assert_eq!(exit_code(&done, Some(Abort::Timeout)), exit::EXIT_TIMEOUT);
    assert_eq!(
        exit_code(&done, Some(Abort::Interrupt)),
        exit::EXIT_INTERRUPTED
    );
    let aborted = ended(json!({"outcome": "aborted"}));
    assert_eq!(exit_code(&aborted, None), exit::EXIT_FAILED);
    assert_eq!(exit_code(&TurnResult::default(), None), exit::EXIT_FAILED);
}

#[test]
fn abort_codes_are_frontend_codes() {
    assert_eq!(Abort::Timeout.code(), exit::TIMEOUT_CODE);
    assert_eq!(Abort::Interrupt.code(), exit::INTERRUPTED_CODE);
}
