//! 不碰总线、不开流的纯逻辑：错误种类映射、请求路径、Response 解读、来源类型取交集。

use super::dbus::{request_path, requested_types, response_outcome};
use super::results::{Results, SOURCE_MONITOR, SOURCE_WINDOW};
use super::*;

fn probe_with(monitor: bool, window: bool) -> PortalProbe {
    PortalProbe {
        version: 5,
        monitor,
        window,
        persist: true,
        cursor_hidden: true,
    }
}

#[test]
fn gone_only_when_the_target_cannot_come_back() {
    for e in [
        PortalError::Closed,
        PortalError::StreamEnded,
        PortalError::Denied,
    ] {
        assert!(matches!(to_capture_error(e), CaptureError::Gone(_)));
    }
    for e in [
        PortalError::NoFrameYet,
        PortalError::Cancelled,
        PortalError::Unavailable("x".into()),
        PortalError::Stream("x".into()),
        PortalError::Negotiation("x".into()),
        PortalError::Bus("x".into()),
    ] {
        assert!(matches!(to_capture_error(e), CaptureError::Failed(_)));
    }
}

#[test]
fn capture_error_keeps_the_reason_for_logs() {
    let CaptureError::Failed(reason) = to_capture_error(PortalError::Bus("boom".into())) else {
        panic!("bus errors are retryable");
    };
    assert!(reason.contains("boom"));
}

#[test]
fn request_path_follows_the_portal_naming_rule() {
    assert_eq!(
        request_path(":1.42", "stabledge_abc"),
        "/org/freedesktop/portal/desktop/request/1_42/stabledge_abc"
    );
}

#[test]
fn response_codes_map_to_outcomes() {
    assert!(response_outcome(0, Results::new()).is_ok());
    assert_eq!(
        response_outcome(1, Results::new()),
        Err(PortalError::Cancelled)
    );
    assert_eq!(
        response_outcome(2, Results::new()),
        Err(PortalError::Denied)
    );
}

#[test]
fn requested_types_are_limited_to_what_the_portal_offers() {
    let both = PortalRequest {
        monitor: true,
        window: true,
        restore_token: None,
    };
    assert_eq!(
        requested_types(&both, &probe_with(true, true)),
        Ok(SOURCE_MONITOR | SOURCE_WINDOW)
    );
    assert_eq!(
        requested_types(&both, &probe_with(true, false)),
        Ok(SOURCE_MONITOR)
    );
    let window_only = PortalRequest {
        window: true,
        ..PortalRequest::default()
    };
    assert!(matches!(
        requested_types(&window_only, &probe_with(true, false)),
        Err(PortalError::Unavailable(_))
    ));
}

#[test]
fn missing_source_type_falls_back_to_what_was_asked() {
    let window_only = PortalRequest {
        window: true,
        ..PortalRequest::default()
    };
    assert_eq!(fallback_kind(&window_only), PickedKind::Window);
    let both = PortalRequest {
        monitor: true,
        window: true,
        restore_token: None,
    };
    assert_eq!(fallback_kind(&both), PickedKind::Monitor);
}

#[test]
fn unknown_handle_reads_as_closed() {
    assert_eq!(capture("no-such-handle").unwrap_err(), PortalError::Closed);
    close("no-such-handle");
}
