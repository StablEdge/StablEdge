use super::*;
use crate::cicd::types::CicdRunState;

#[test]
fn request_parses_action_tag_and_defaults() {
    let status: AgentRequest = serde_json::from_value(json!({ "action": "status" })).unwrap();
    assert_eq!(status, AgentRequest::Status);
    assert!(!status.is_write());

    let run: AgentRequest =
        serde_json::from_value(json!({ "action": "run", "workflow_id": "ci.yml" })).unwrap();
    assert_eq!(
        run,
        AgentRequest::Run {
            workflow_id: "ci.yml".into(),
            branch: None,
            inputs: BTreeMap::new(),
            acknowledged: false,
        }
    );
    assert!(run.is_write());

    let logs: AgentRequest =
        serde_json::from_value(json!({ "action": "logs", "run_id": "1", "job_id": "2" })).unwrap();
    assert!(!logs.is_write());
    for action in ["rerun", "cancel"] {
        let req: AgentRequest =
            serde_json::from_value(json!({ "action": action, "run_id": "9" })).unwrap();
        assert!(req.is_write());
    }
}

#[test]
fn request_rejects_unknown_action_and_missing_fields() {
    assert!(serde_json::from_value::<AgentRequest>(json!({ "action": "delete_repo" })).is_err());
    assert!(serde_json::from_value::<AgentRequest>(json!({ "action": "detail" })).is_err());
}

#[test]
fn write_quota_is_per_thread_and_refundable() {
    let mut used = BTreeMap::new();
    for _ in 0..2 {
        reserve_in(&mut used, "t1", 2).unwrap();
    }
    let err = reserve_in(&mut used, "t1", 2).unwrap_err();
    assert_eq!(err.code, codes::AGENT_LIMIT_REACHED);
    reserve_in(&mut used, "t2", 2).unwrap();
    release_in(&mut used, "t1");
    reserve_in(&mut used, "t1", 2).unwrap();
    release_in(&mut used, "missing");
    assert!(!used.contains_key("missing"));
}

#[test]
fn run_brief_shortens_commit_and_keeps_state() {
    let run = CicdRun {
        id: "42".into(),
        number: Some(7),
        name: "Build".into(),
        config_path: Some(".github/workflows/ci.yml".into()),
        branch: Some("main".into()),
        commit: "abcdef1234567890".into(),
        event: Some("push".into()),
        state: CicdRunState::Failed,
        web_url: None,
        created_at: None,
        updated_at: None,
        attempt: None,
    };
    let brief = run_brief(&run);
    assert_eq!(brief["commit"], "abcdef1");
    assert_eq!(brief["state"], "failed");
    assert_eq!(brief["configPath"], ".github/workflows/ci.yml");
}
