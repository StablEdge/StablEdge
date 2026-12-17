use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::reply_line;

fn code_of(error: BridgeError) -> Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<Value>(&line).unwrap_or_default()["error"]["code"].clone()
}

#[test]
fn plain_turns_stay_plain() {
    assert_eq!(parse(&json!({})).ok(), Some(None));
    assert_eq!(parse(&json!({"unattended": false})).ok(), Some(None));
    assert_eq!(parse(&json!({"unattended": null})).ok(), Some(None));
}

#[test]
fn unattended_takes_an_optional_known_profile() {
    assert_eq!(
        parse(&json!({"unattended": true})).ok(),
        Some(Some(Unattended { requested: None }))
    );
    assert_eq!(
        parse(&json!({"unattended": true, "unattended_profile": "workspace-write"})).ok(),
        Some(Some(Unattended {
            requested: Some(RemotePermission::WorkspaceWrite)
        }))
    );
}

#[test]
fn bad_shapes_are_rejected_before_anything_is_written() {
    for params in [
        json!({"unattended": "yes"}),
        json!({"unattended": true, "unattended_profile": "root"}),
        json!({"unattended": true, "unattended_profile": 1}),
        json!({"unattended_profile": "full"}),
    ] {
        let error = parse(&params).err();
        assert_eq!(
            error.map(code_of),
            Some(json!(codes::BAD_REQUEST)),
            "{params}"
        );
    }
}

#[test]
fn the_setting_is_a_ceiling() {
    use RemotePermission::{Full, ReadOnly, WorkspaceWrite};
    assert_eq!(effective(None, WorkspaceWrite), WorkspaceWrite);
    assert_eq!(effective(Some(Full), WorkspaceWrite), WorkspaceWrite);
    assert_eq!(effective(Some(ReadOnly), Full), ReadOnly);
    assert_eq!(effective(Some(Full), ReadOnly), ReadOnly);
}

#[test]
fn apply_marks_the_request_unattended() {
    let mut request: SendMessageRequest =
        serde_json::from_value(json!({"thread_id": "t", "message": "m", "stream_id": "s"}))
            .unwrap_or_else(|error| panic!("request fixture: {error}"));
    apply(&mut request, RemotePermission::WorkspaceWrite);
    assert_eq!(request.unattended, Some(true));
    assert_eq!(
        request.unattended_profile.as_deref(),
        Some("workspace-write")
    );
}
