use super::{created_json, target_json};
use crate::peer::create::Created;
use crate::peer::service::{PeerError, Sent};
use crate::peer::target::Target;
use crate::peer::types::{codes, WorkspaceRef, STATUS_QUEUED};

fn project(uuid: &str, name: &str) -> Option<WorkspaceRef> {
    Some(WorkspaceRef {
        uuid: uuid.to_owned(),
        name: name.to_owned(),
    })
}

#[test]
fn created_receipt_names_the_target_project() {
    let created = Created {
        thread_id: "thread-new".to_owned(),
        title: "整理".to_owned(),
        target: Target {
            workspace: project("ws-2", "报表"),
            source: project("ws-1", "主项目"),
            cross_project: true,
        },
        sent: Sent {
            message_id: "pm_1".to_owned(),
            chain_id: "pm_1".to_owned(),
            to_thread_id: "thread-new".to_owned(),
            hop: 0,
            resolved: None,
        },
        model_key: Some("openai/gpt".to_owned()),
        reasoning_effort: Some("high".to_owned()),
    };
    let body = created_json(&Ok(created));
    assert_eq!(body["model_key"], "openai/gpt");
    assert_eq!(body["reasoning_effort"], "high");
    assert_eq!(body["ok"], true);
    assert_eq!(body["thread_id"], "thread-new");
    assert_eq!(body["workspace_uuid"], "ws-2");
    assert_eq!(body["workspace_name"], "报表");
    assert_eq!(body["source_workspace_name"], "主项目");
    assert_eq!(body["cross_project"], true);
    assert_eq!(body["status"], STATUS_QUEUED);
}

#[test]
fn global_target_is_null_workspace() {
    let body = target_json(&Ok(Target {
        workspace: None,
        source: project("ws-1", "主项目"),
        cross_project: true,
    }));
    assert_eq!(body["ok"], true);
    assert!(body["workspace_uuid"].is_null());
    assert!(body["workspace_name"].is_null());
    assert_eq!(body["source_workspace_uuid"], "ws-1");
}

#[test]
fn resolution_errors_carry_candidates_only_when_present() {
    let error = PeerError::new(codes::WORKSPACE_AMBIGUOUS, "two")
        .with_candidates(vec![project("ws-3", "同名").unwrap()]);
    let body = target_json(&Err(error));
    assert_eq!(body["ok"], false);
    assert_eq!(body["error"]["code"], codes::WORKSPACE_AMBIGUOUS);
    assert_eq!(body["error"]["candidates"][0]["uuid"], "ws-3");
    assert_eq!(body["error"]["candidates"][0]["name"], "同名");
    assert!(body["error"]["candidates"][0].get("path").is_none());

    let plain = target_json(&Err(PeerError::new(codes::THREAD_NOT_FOUND, "x")));
    assert!(plain["error"].get("candidates").is_none());
}
