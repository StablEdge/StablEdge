use axum::http::StatusCode;
use serde_json::json;

use super::*;
use crate::screen_capture::ScreenCaptureError;

fn monitor() -> Monitor {
    Monitor {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        scale_factor: 1.0,
        primary: true,
    }
}

#[test]
fn available_screen_passes_the_gate() {
    assert_eq!(unavailable(ScreenCap::Available), None);
}

#[test]
fn no_display_is_a_409_with_its_code() {
    let error = unavailable(ScreenCap::NoDisplay).expect("no display must be refused");
    assert_eq!(error.status, StatusCode::CONFLICT);
    assert_eq!(error.code, SCREEN_NO_DISPLAY);
}

#[test]
fn no_permission_and_unsupported_have_their_own_codes() {
    let denied = unavailable(ScreenCap::NoPermission).unwrap();
    assert_eq!(
        (denied.status, denied.code),
        (StatusCode::FORBIDDEN, SCREEN_NO_PERMISSION)
    );
    let missing = unavailable(ScreenCap::Unsupported).unwrap();
    assert_eq!(
        (missing.status, missing.code),
        (StatusCode::NOT_IMPLEMENTED, SCREEN_UNSUPPORTED)
    );
}

#[test]
fn zero_monitors_count_as_no_display() {
    let error = monitor_count(Ok(Vec::new())).unwrap_err();
    assert_eq!(error.code, SCREEN_NO_DISPLAY);
    assert_eq!(error.status, StatusCode::CONFLICT);
}

#[test]
fn listing_failure_is_capture_failed() {
    let error = monitor_count(Err(ScreenCaptureError::Failed("boom".into()))).unwrap_err();
    assert_eq!(error.code, SCREEN_CAPTURE_FAILED);
    assert_eq!(error.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(error.message.contains("boom"));
}

#[test]
fn listed_monitors_are_counted() {
    assert_eq!(monitor_count(Ok(vec![monitor(), monitor()])), Ok(2));
}

#[test]
fn error_body_carries_the_code_at_top_level_and_in_error() {
    let body = unavailable(ScreenCap::NoDisplay).unwrap().body();
    assert_eq!(body["success"], json!(false));
    assert_eq!(body["code"], json!(SCREEN_NO_DISPLAY));
    assert_eq!(body["error"]["code"], json!(SCREEN_NO_DISPLAY));
    assert_eq!(body["error"]["message"], body["message"]);
    assert!(body["error"]["type"].is_string());
}
