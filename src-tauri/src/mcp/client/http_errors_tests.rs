use super::*;
use rmcp::transport::streamable_http_client::{AuthRequiredError, HttpStatusError};
use std::borrow::Cow;

fn wrap(error: HttpError) -> DynamicTransportError {
    DynamicTransportError::from_parts("test", std::any::TypeId::of::<HttpError>(), Box::new(error))
}

fn init(error: HttpError) -> ClientInitializeError {
    ClientInitializeError::TransportError {
        error: wrap(error),
        context: Cow::Borrowed("send initialize request"),
    }
}

fn unexpected(text: &str) -> HttpError {
    StreamableHttpError::UnexpectedServerResponse(Cow::Owned(text.to_owned()))
}

#[test]
fn auth_challenges_map_to_auth_codes() {
    let challenged =
        StreamableHttpError::AuthRequired(AuthRequiredError::new("Bearer realm=\"x\"".into()));
    assert_eq!(
        remote_init_error(&init(challenged)).unwrap().code,
        LOCAL_MCP_AUTH_REQUIRED
    );
    let bare = unexpected("HTTP 401 Unauthorized: token tok-secret rejected");
    let mapped = remote_init_error(&init(bare)).unwrap();
    assert_eq!(mapped.code, LOCAL_MCP_AUTH_REQUIRED);
    assert!(!mapped.message.contains("tok-secret"));
    let forbidden = unexpected("HTTP 403 Forbidden: nope");
    assert_eq!(
        remote_init_error(&init(forbidden)).unwrap().code,
        LOCAL_MCP_AUTH_FAILED
    );
}

#[test]
fn legacy_sse_statuses_during_handshake_are_unsupported() {
    for text in [
        "HTTP 405 Method Not Allowed: ",
        "HTTP 404 Not Found: <html>",
        "HTTP 400 Bad Request: x",
    ] {
        let mapped = remote_init_error(&init(unexpected(text))).unwrap();
        assert_eq!(mapped.code, LOCAL_MCP_TRANSPORT_UNSUPPORTED, "{text}");
        assert!(mapped.message.contains("HTTP+SSE"));
        assert!(should_fall_back_to_sse(&init(unexpected(text))), "{text}");
    }
    assert!(remote_init_error(&init(unexpected("HTTP 418 I'm a teapot: x"))).is_none());
    let server = StreamableHttpError::HttpStatus(HttpStatusError::new(503, None));
    assert!(remote_init_error(&init(server)).is_none());
}

#[test]
fn fallback_failure_prefers_the_fallback_cause() {
    let error = ClientInitializeError::LegacyFallbackFailed {
        discover: Box::new(ClientInitializeError::Cancelled),
        fallback: Box::new(init(unexpected("HTTP 405 Method Not Allowed: "))),
    };
    assert_eq!(
        remote_init_error(&error).unwrap().code,
        LOCAL_MCP_TRANSPORT_UNSUPPORTED
    );
}

#[test]
fn send_errors_only_classify_auth_and_blocked() {
    assert_eq!(
        remote_send_code(&wrap(unexpected("HTTP 401 Unauthorized: x"))),
        Some(LOCAL_MCP_AUTH_REQUIRED)
    );
    assert_eq!(
        remote_send_code(&wrap(unexpected("HTTP 404 Not Found: x"))),
        None
    );
    assert_eq!(
        remote_send_code(&wrap(StreamableHttpError::SessionExpired)),
        None
    );
}

#[test]
fn redirect_and_resolver_rejections_are_url_blocked() {
    let redirect = DynamicTransportError::from_parts(
        "test",
        std::any::TypeId::of::<RedirectRejection>(),
        Box::new(RedirectRejection::Downgrade),
    );
    assert_eq!(remote_send_code(&redirect), Some(LOCAL_MCP_URL_BLOCKED));
    let resolve = DynamicTransportError::from_parts(
        "test",
        std::any::TypeId::of::<ResolveBlocked>(),
        Box::new(ResolveBlocked),
    );
    assert_eq!(remote_send_code(&resolve), Some(LOCAL_MCP_URL_BLOCKED));
}

#[test]
fn fallback_only_for_legacy_statuses() {
    let bare = unexpected("HTTP 401 Unauthorized: x");
    assert!(!should_fall_back_to_sse(&init(bare)));
    let server = StreamableHttpError::HttpStatus(HttpStatusError::new(503, None));
    assert!(!should_fall_back_to_sse(&init(server)));
    assert!(!should_fall_back_to_sse(&ClientInitializeError::Cancelled));
    let blocked = ClientInitializeError::TransportError {
        error: DynamicTransportError::from_parts(
            "test",
            std::any::TypeId::of::<ResolveBlocked>(),
            Box::new(ResolveBlocked),
        ),
        context: Cow::Borrowed("send initialize request"),
    };
    assert!(!should_fall_back_to_sse(&blocked));
}

#[test]
fn legacy_open_errors_map_to_local_codes() {
    use super::super::sse_endpoint::EndpointRejection;
    let cases = [
        (LegacySseError::Status(401), LOCAL_MCP_AUTH_REQUIRED),
        (LegacySseError::Status(403), LOCAL_MCP_AUTH_FAILED),
        (LegacySseError::Status(405), LOCAL_MCP_TRANSPORT_UNSUPPORTED),
        (
            LegacySseError::NotEventStream,
            LOCAL_MCP_TRANSPORT_UNSUPPORTED,
        ),
        (LegacySseError::Status(500), LOCAL_MCP_START_FAILED),
        (
            LegacySseError::Endpoint(EndpointRejection::CrossOrigin),
            LOCAL_MCP_URL_BLOCKED,
        ),
        (
            LegacySseError::ClosedBeforeEndpoint,
            LOCAL_MCP_PROTOCOL_ERROR,
        ),
    ];
    for (error, code) in cases {
        assert_eq!(legacy_open_error(&error).code, code, "{error}");
    }
}

#[test]
fn legacy_send_errors_classify_auth_and_blocked_only() {
    let wrap_legacy = |error: LegacySseError| {
        DynamicTransportError::from_parts(
            "test",
            std::any::TypeId::of::<LegacySseError>(),
            Box::new(error),
        )
    };
    assert_eq!(
        remote_send_code(&wrap_legacy(LegacySseError::Status(401))),
        Some(LOCAL_MCP_AUTH_REQUIRED)
    );
    assert_eq!(
        remote_send_code(&wrap_legacy(LegacySseError::Status(404))),
        None
    );
    let handshake = ClientInitializeError::TransportError {
        error: wrap_legacy(LegacySseError::Status(404)),
        context: Cow::Borrowed("send initialize request"),
    };
    assert!(remote_init_error(&handshake).is_none());
}

#[test]
fn status_text_parsing() {
    assert_eq!(status_of_text("HTTP 405 Method Not Allowed: x"), Some(405));
    assert_eq!(status_of_text("unexpected"), None);
}
