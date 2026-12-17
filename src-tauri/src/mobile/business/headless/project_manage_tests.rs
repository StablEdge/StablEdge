//! 转联调组的候选与选成员：口径同图形版 bridgeManage.ts（`candidateId` / `convertCandidates` /
//! `convertCoordination`）。删项目与写库要宿主上下文，主体的可测部分在 `workspace_host_tests.rs`。
use std::path::PathBuf;

use serde_json::json;

use super::*;

const ROOT: &str = "/home/me/proj";

fn candidate(path: &str, name: &str, root: bool) -> NestedGitCandidate {
    NestedGitCandidate {
        path: PathBuf::from(path),
        name: name.into(),
        is_workspace_root: root,
        already_registered: false,
        workspace_uuid: None,
    }
}

fn detection(candidates: Vec<NestedGitCandidate>) -> NestedGitDetection {
    NestedGitDetection {
        workspace_uuid: "ws-1".into(),
        workspace_path: PathBuf::from(ROOT),
        workspace_name: "proj".into(),
        parent_is_git_repo: true,
        candidates,
        can_convert: true,
        reason: None,
    }
}

fn three() -> NestedGitDetection {
    detection(vec![
        candidate(ROOT, "proj", true),
        candidate("/home/me/proj/api", "api", false),
        candidate("/home/me/proj/web", "web", false),
    ])
}

#[test]
fn candidate_ids_are_paths_relative_to_the_project_root() {
    assert_eq!(candidate_id(ROOT, &candidate(ROOT, "proj", true)), ".");
    assert_eq!(candidate_id(ROOT, &candidate(ROOT, "proj", false)), ".");
    let api = candidate("/home/me/proj/api", "api", false);
    assert_eq!(candidate_id(ROOT, &api), "api");
    let windows = candidate(r"C:\w\proj\web", "web", false);
    assert_eq!(candidate_id(r"C:\w\proj", &windows), "web");
    // 不在根下的（不该有）原样给出，同前端。
    let outside = candidate("/elsewhere/x", "x", false);
    assert_eq!(candidate_id(ROOT, &outside), "elsewhere/x");
}

#[test]
fn candidate_answer_carries_bounds_and_hides_absolute_paths() {
    let body = candidates_body(&three());
    assert_eq!(body["can_convert"], true);
    assert_eq!(body["reason"], Value::Null);
    assert_eq!(body["min"], COMPOSITE_MIN_MEMBERS);
    assert_eq!(body["max"], COMPOSITE_MAX_MEMBERS);
    assert_eq!(
        body["candidates"],
        json!([
            { "id": ".", "name": "proj", "is_root": true },
            { "id": "api", "name": "api", "is_root": false },
            { "id": "web", "name": "web", "is_root": false },
        ])
    );
    assert!(!body.to_string().contains(ROOT));
}

#[test]
fn without_members_every_candidate_is_picked() {
    let specs = pick_members(&three(), None).expect("all");
    let paths: Vec<_> = specs.iter().map(|spec| spec.path.clone()).collect();
    assert_eq!(
        paths,
        vec![
            PathBuf::from(ROOT),
            PathBuf::from("/home/me/proj/api"),
            PathBuf::from("/home/me/proj/web"),
        ]
    );
    assert!(specs.iter().all(|spec| spec.role_description.is_empty()));
    assert_eq!(specs[1].name.as_deref(), Some("api"));
}

#[test]
fn picked_members_keep_their_trimmed_roles() {
    let members = json!([{ "id": "api", "role": "  后端  " }, { "id": "web" }]);
    let specs = pick_members(&three(), Some(&members)).expect("two");
    assert_eq!(specs.len(), 2);
    assert_eq!(specs[0].role_description, "后端");
    assert_eq!(specs[1].role_description, "");
}

#[test]
fn unknown_members_are_bad_requests() {
    let members = json!([{ "id": "api" }, { "id": "nope" }]);
    let fail = pick_members(&three(), Some(&members)).expect_err("unknown");
    assert_eq!(fail.code, code::BAD_REQUEST);
    assert_eq!(fail.message, "unknown member: nope");
    // 不是对象的成员按空 id。
    let fail = pick_members(&three(), Some(&json!(["api"]))).expect_err("not object");
    assert_eq!(fail.message, "unknown member: ");
}

#[test]
fn member_counts_outside_the_bounds_are_bad_requests() {
    let expected = format!("pick {COMPOSITE_MIN_MEMBERS} to {COMPOSITE_MAX_MEMBERS} repositories");
    let one = pick_members(&three(), Some(&json!([{ "id": "api" }]))).expect_err("one");
    assert_eq!(one.code, code::BAD_REQUEST);
    assert_eq!(one.message, expected);
    let many: Vec<NestedGitCandidate> = (0..=COMPOSITE_MAX_MEMBERS)
        .map(|index| candidate(&format!("{ROOT}/r{index}"), &format!("r{index}"), false))
        .collect();
    let too_many = pick_members(&detection(many), None).expect_err("too many");
    assert_eq!(too_many.message, expected);
    let exact = pick_members(&three(), Some(&json!([{ "id": "." }, { "id": "web" }])));
    assert_eq!(
        exact.expect("bounds are inclusive").len(),
        COMPOSITE_MIN_MEMBERS
    );
}
