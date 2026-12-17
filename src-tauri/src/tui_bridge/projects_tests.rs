use std::path::PathBuf;

use serde_json::{json, Value};

use super::archive::{archived_item, matches, purge_confirm_text};
use super::composite::{candidate_id, candidates_body, pick_members, ROOT_CANDIDATE_ID};
use super::manage::{delete_summary, reject_in_use};
use super::remote::{trust_step, TrustStep};
use super::*;
use crate::commands::remote_core::{status, SshTestConnectionResult};
use crate::commands::storage::ThreadInfo;
use crate::commands::workspace_core::codes::WORKSPACE_COMPOSITE_MEMBER_INVALID;
use crate::commands::workspace_core::composite::{NestedGitCandidateInfo, NestedGitDetectionInfo};
use crate::storage::db::{WorkspaceRow, COMPOSITE_MAX_MEMBERS, COMPOSITE_MIN_MEMBERS};
use crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;

const ROOT: &str = "/home/me/app";
const FINGERPRINT: &str = "SHA256:abc";

fn thread(id: &str, title: &str) -> ThreadInfo {
    ThreadInfo {
        id: id.into(),
        title: title.into(),
        created_at: 1,
        updated_at: 2,
        is_pinned: false,
        msg_count: 3,
        token_count: 0,
        summary: None,
        workspace_uuid: Some("ws-1".into()),
        cache_epoch: 0,
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: None,
        archived_at: Some(10),
    }
}

fn project(name: &str, archived: bool) -> WorkspaceRow {
    WorkspaceRow {
        uuid: "ws-1".into(),
        path: PathBuf::from(ROOT),
        name: name.into(),
        created_at: String::new(),
        last_opened_at: String::new(),
        is_pinned: false,
        kind: "local".into(),
        ssh_profile_id: None,
        sort_order: None,
        archived_at: archived.then(|| "2025-01-01T00:00:00Z".to_owned()),
    }
}

fn candidate(path: &str, name: &str, is_root: bool) -> NestedGitCandidateInfo {
    NestedGitCandidateInfo {
        path: path.into(),
        name: name.into(),
        is_workspace_root: is_root,
        already_registered: false,
        workspace_uuid: None,
    }
}

fn detection(candidates: Vec<NestedGitCandidateInfo>) -> NestedGitDetectionInfo {
    NestedGitDetectionInfo {
        workspace_uuid: "ws-1".into(),
        workspace_path: ROOT.into(),
        workspace_name: "app".into(),
        parent_is_git_repo: true,
        candidates,
        can_convert: true,
        reason: None,
    }
}

fn tested(status: &str, fingerprint: Option<&str>) -> SshTestConnectionResult {
    SshTestConnectionResult {
        status: status.into(),
        fingerprint: fingerprint.map(str::to_owned),
        key_type: Some("ssh-ed25519".into()),
        message: None,
    }
}

#[test]
fn purge_confirm_text_is_title_or_short_id() {
    assert_eq!(purge_confirm_text(&thread("thread-x", "  Plan  ")), "Plan");
    let untitled = thread("thread-0123456789abcdef", " ");
    assert_eq!(purge_confirm_text(&untitled), "01234567");
    assert_eq!(purge_confirm_text(&thread("abc", "")), "abc");
}

#[test]
fn archived_item_flags_restore_still_hidden() {
    let info = thread("thread-1", "t");
    let hidden = archived_item(&info, Some(&project("Proj", true)));
    assert_eq!(hidden["project_name"], "Proj");
    assert_eq!(hidden["restore_still_hidden"], true);
    let visible = archived_item(&info, Some(&project("Proj", false)));
    assert_eq!(visible["restore_still_hidden"], false);
    let global = archived_item(&info, None);
    assert_eq!(global["project_name"], Value::Null);
    assert_eq!(global["restore_still_hidden"], false);
}

#[test]
fn archived_filter_matches_title_or_project_name() {
    let info = thread("thread-1", "Release Notes");
    let row = project("Backend", false);
    assert!(matches(&info, Some(&row), ""));
    assert!(matches(&info, Some(&row), "release"));
    assert!(matches(&info, Some(&row), "backend"));
    assert!(!matches(&info, Some(&row), "mobile"));
    assert!(!matches(&info, None, "backend"));
}

#[test]
fn confirm_text_must_match_after_trim() {
    assert!(check_confirm_text(&json!({ "confirm_text": " Proj " }), "Proj").is_ok());
    let wrong = check_confirm_text(&json!({ "confirm_text": "proj" }), "Proj").unwrap_err();
    assert_eq!(wrong.code, names::codes::CONFIRM_TEXT_MISMATCH);
    let missing = check_confirm_text(&json!({}), "Proj").unwrap_err();
    assert_eq!(missing.code, names::codes::CONFIRM_TEXT_MISMATCH);
}

#[test]
fn confirm_card_carries_summary_and_confirm_text() {
    let card = confirm_card(
        text_keys::DELETE_CONFIRM,
        &[("name", "Proj"), ("count", "2")],
        "workspace",
        json!({ "uuid": "ws-1" }),
        Some("Proj"),
    );
    assert_eq!(card.code, MANAGE_CONFIRM_REQUIRED);
    assert_eq!(card.detail.extra["workspace"]["uuid"], "ws-1");
    assert_eq!(card.detail.extra["confirm_text"], "Proj");
    let plain = confirm_card(text_keys::HOST_DELETE_CONFIRM, &[], "host", json!({}), None);
    assert!(!plain.detail.extra.contains_key("confirm_text"));
}

#[test]
fn deleting_the_current_project_is_rejected() {
    let params = json!({ "current_workspace_uuid": "ws-1" });
    let error = reject_in_use(&params, "ws-1").unwrap_err();
    assert_eq!(error.code, names::codes::WORKSPACE_IN_USE);
    assert!(reject_in_use(&params, "ws-2").is_ok());
    assert!(reject_in_use(&json!({}), "ws-1").is_ok());
}

#[test]
fn delete_summary_keeps_directory() {
    let summary = delete_summary(&project("Proj", false), 4);
    assert_eq!(summary["thread_count"], 4);
    assert_eq!(summary["keeps_directory"], true);
    assert_eq!(summary["name"], "Proj");
}

#[test]
fn candidate_ids_are_relative_to_the_root() {
    let root = candidate(ROOT, "app", true);
    let nested = candidate(&format!("{ROOT}/api"), "api", false);
    let windows = candidate(&format!("{ROOT}\\web"), "web", false);
    assert_eq!(candidate_id(ROOT, &root), ROOT_CANDIDATE_ID);
    assert_eq!(candidate_id(ROOT, &nested), "api");
    assert_eq!(candidate_id(ROOT, &windows), "web");
    let body = candidates_body(&detection(vec![root, nested]));
    assert_eq!(body["candidates"][0]["id"], ROOT_CANDIDATE_ID);
    assert_eq!(body["candidates"][1]["id"], "api");
    assert_eq!(body["min"], COMPOSITE_MIN_MEMBERS);
    assert_eq!(body["max"], COMPOSITE_MAX_MEMBERS);
    assert!(!body.to_string().contains(&format!("{ROOT}/api")));
}

#[test]
fn pick_members_defaults_to_all_and_checks_ids_and_counts() {
    let found = detection(vec![
        candidate(ROOT, "app", true),
        candidate(&format!("{ROOT}/api"), "api", false),
    ]);
    let all = pick_members(&found, None).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[1].path, format!("{ROOT}/api"));
    assert_eq!(all[1].name.as_deref(), Some("api"));
    let chosen = json!([{ "id": ".", "name": "root", "role": "host" }, { "id": "api" }]);
    let picked = pick_members(&found, Some(&chosen)).unwrap();
    assert_eq!(picked[0].name.as_deref(), Some("root"));
    assert_eq!(picked[0].role_description, "host");
    let unknown = pick_members(&found, Some(&json!([{ "id": "." }, { "id": "nope" }])));
    assert_eq!(
        unknown.unwrap_err().code,
        WORKSPACE_COMPOSITE_MEMBER_INVALID
    );
    let too_few = pick_members(&found, Some(&json!([{ "id": "." }])));
    assert_eq!(
        too_few.unwrap_err().code,
        WORKSPACE_COMPOSITE_MEMBER_INVALID
    );
    assert!(pick_members(&found, Some(&json!("api"))).is_err());
}

#[test]
fn trust_only_writes_an_unchanged_first_seen_key() {
    assert_eq!(
        trust_step(&tested(status::OK, None), FINGERPRINT),
        TrustStep::AlreadyTrusted
    );
    assert_eq!(
        trust_step(
            &tested(status::UNKNOWN_HOST, Some(FINGERPRINT)),
            FINGERPRINT
        ),
        TrustStep::Write {
            fingerprint: FINGERPRINT.into(),
            key_type: "ssh-ed25519".into(),
        }
    );
    assert_eq!(
        trust_step(
            &tested(status::UNKNOWN_HOST, Some("SHA256:new")),
            FINGERPRINT
        ),
        TrustStep::Stale
    );
    assert_eq!(
        trust_step(
            &tested(status::HOST_KEY_MISMATCH, Some(FINGERPRINT)),
            FINGERPRINT
        ),
        TrustStep::Mismatch
    );
}

#[test]
fn every_method_is_handled_and_names_are_unique() {
    let all = [
        names::methods::THREADS_SEARCH,
        names::methods::THREADS_ARCHIVED_LIST,
        names::methods::THREADS_ARCHIVE,
        names::methods::THREADS_PURGE,
        names::methods::WORKSPACES_RENAME,
        names::methods::WORKSPACES_PIN,
        names::methods::WORKSPACES_ARCHIVE,
        names::methods::WORKSPACES_DELETE,
        names::methods::WORKSPACES_ORDER,
        names::methods::WORKSPACES_CONVERT_CANDIDATES,
        names::methods::WORKSPACES_CONVERT,
        names::methods::WORKSPACES_COMPOSITE_CREATE,
        names::methods::WORKSPACES_MEMBERS_LIST,
        names::methods::WORKSPACES_MEMBERS_SET,
        names::methods::WORKSPACES_RELOCATE_PREVIEW,
        names::methods::WORKSPACES_RELOCATE,
        names::methods::WORKSPACES_REGISTER_REMOTE,
        names::methods::REMOTE_HOSTS_LIST,
        names::methods::REMOTE_HOSTS_UPSERT,
        names::methods::REMOTE_HOSTS_DELETE,
        names::methods::REMOTE_HOSTS_TEST,
        names::methods::REMOTE_HOSTS_TRUST,
        names::methods::REMOTE_DIR_LIST,
    ];
    assert!(all.iter().all(|method| handles(method)));
    let unique: std::collections::HashSet<_> = all.iter().collect();
    assert_eq!(unique.len(), all.len());
    assert!(!handles("threads.list"));
    assert!(!handles("workspaces.list"));
    assert!(!handles("workspaces.open"));
}

#[test]
fn capabilities_are_pinned() {
    assert_eq!(
        capabilities(),
        [
            "threads.search",
            "threads.archive",
            "workspaces.manage",
            "workspaces.relocate",
            "remote.hosts",
        ]
    );
}

#[test]
fn limit_param_defaults_and_caps() {
    assert_eq!(limit_param(&json!({}), 50, 500), 50);
    assert_eq!(limit_param(&json!({ "limit": 0 }), 50, 500), 50);
    assert_eq!(limit_param(&json!({ "limit": 9999 }), 50, 500), 500);
    assert_eq!(limit_param(&json!({ "limit": 7 }), 50, 500), 7);
}
