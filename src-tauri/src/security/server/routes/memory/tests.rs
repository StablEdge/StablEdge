use super::*;
use crate::storage::db::open_user_db;
use serde_json::Value;

#[test]
fn project_memory_rejects_missing_global_and_unknown_scope() {
    let missing =
        required_project_workspace_from_scope("", ProjectMemoryScope::Unknown).unwrap_err();
    assert!(missing.to_string().contains(MEMORY_THREAD_REQUIRED));

    let global =
        required_project_workspace_from_scope("global", ProjectMemoryScope::Global).unwrap_err();
    assert!(global.to_string().contains(MEMORY_PROJECT_UNAVAILABLE));

    let unknown =
        required_project_workspace_from_scope("missing", ProjectMemoryScope::Unknown).unwrap_err();
    assert!(unknown.to_string().contains(MEMORY_THREAD_UNKNOWN));
}

#[test]
fn update_and_forget_resolve_catalog_short_ids() {
    let root = tempfile::tempdir().unwrap();
    let mut conn = open_user_db(root.path()).unwrap();
    let entry = crate::recall::memory::append(
        &mut conn,
        MemoryScope::User,
        None,
        "发布前先打 tag",
        &[],
        MemorySource::Agent,
        None,
    )
    .unwrap();
    let short = crate::recall::memory_kind::short_id(&entry.id);

    assert_eq!(resolve_memory_id(&conn, &short, None).unwrap(), entry.id);
    assert_eq!(resolve_memory_id(&conn, &entry.id, None).unwrap(), entry.id);
    assert_eq!(
        resolve_memory_id(&conn, "00000000", None).unwrap(),
        "00000000"
    );
}

#[test]
fn memory_approval_is_bound_to_exact_thread_action_and_parameters() {
    let issued_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let params = json!({
        "action": "update",
        "expected_revision": 2,
        "kind": "deep",
        "memory_id": "mem-1",
        "scope": "",
        "tags": ["stable"],
        "text": "replacement",
        "title": "",
        "tool": "memory",
    });
    let tags = ["stable".to_string()];
    let validation = |thread_id, kind| MemoryApprovalValidation {
        action: "update",
        thread_id,
        scope: "",
        memory_id: "mem-1",
        expected_revision: 2,
        kind,
        title: "",
        text: "replacement",
        tags: &tags,
    };
    let mut approval = MemoryApproval {
        receipt_id: "approval-1".into(),
        decision_source: "user".into(),
        action: "update".into(),
        parent_thread_id: "thread-1".into(),
        tool_call_id: "call-1".into(),
        params_sha256: format!("{:x}", Sha256::digest(params.to_string().as_bytes())),
        issued_at_ms,
        policy_version: MEMORY_APPROVAL_POLICY_VERSION,
    };
    assert!(validate_memory_approval(&approval, validation("thread-1", "deep")).is_ok());
    assert!(
        validate_memory_approval(&approval, validation("thread-1", "experience")).is_err(),
        "approving one kind must not authorize writing another"
    );

    approval.parent_thread_id = "other-thread".into();
    let rejected = validate_memory_approval(&approval, validation("thread-1", "deep")).unwrap_err();
    assert!(matches!(rejected, SecurityError::Unauthorized(_)));
    assert!(rejected.to_string().contains("MEMORY_APPROVAL_INVALID"));
}

#[test]
fn unchanged_flag_is_only_serialized_when_set() {
    let entry = || MemoryEntry {
        schema_version: 2,
        id: "mem-1".into(),
        scope: MemoryScope::User,
        kind: MemoryKind::Experience,
        workspace_uuid: None,
        title: "标题".into(),
        text: "正文".into(),
        tags: vec![],
        source: MemorySource::Agent,
        source_ref: None,
        created_at: 1,
        updated_at: 2,
    };
    let plain = serde_json::to_value(RevisionedMemoryEntry {
        entry: entry(),
        revision: 3,
        unchanged: false,
    })
    .unwrap();
    assert!(plain.get("unchanged").is_none());
    assert_eq!(plain["revision"], 3);
    let same = serde_json::to_value(RevisionedMemoryEntry {
        entry: entry(),
        revision: 3,
        unchanged: true,
    })
    .unwrap();
    assert_eq!(same["unchanged"], true);
}

#[test]
fn update_with_current_content_short_circuits_even_on_stale_revision() {
    let root = tempfile::tempdir().unwrap();
    let mut conn = open_user_db(root.path()).unwrap();
    let entry = crate::recall::memory::append(
        &mut conn,
        MemoryScope::User,
        None,
        "发布前先打 tag",
        &[],
        MemorySource::Agent,
        None,
    )
    .unwrap();
    let same = MemoryChange {
        kind: None,
        title: None,
        text: " 发布前先打 tag ",
        tags: &[],
    };
    let current = dedup::unchanged_update(&conn, &entry.id, None, &same)
        .unwrap()
        .expect("identical update is unchanged");
    assert!(current.unchanged);
    assert_eq!(current.revision, 1);
    let different = MemoryChange {
        text: "发布后再打 tag",
        ..same
    };
    assert!(dedup::unchanged_update(&conn, &entry.id, None, &different)
        .unwrap()
        .is_none());
}

#[test]
fn memory_approval_hash_matches_python_contract_vectors() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../protocol/recall-v1/memory-approval-vectors.json");
    let vectors: Vec<Value> =
        serde_json::from_str(&std::fs::read_to_string(path).expect("contract fixture"))
            .expect("valid contract fixture");

    for vector in vectors {
        let input = &vector["tool_input"];
        let tags: Vec<String> = input["tags"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let actual = approval::memory_params_sha256(&MemoryApprovalValidation {
            action: input["action"].as_str().unwrap_or_default(),
            thread_id: "",
            scope: input["scope"].as_str().unwrap_or_default(),
            memory_id: input["memory_id"].as_str().unwrap_or_default(),
            expected_revision: input["expected_revision"].as_i64().unwrap_or_default(),
            kind: input["kind"].as_str().unwrap_or_default(),
            title: input["title"].as_str().unwrap_or_default(),
            text: input["note"]
                .as_str()
                .or_else(|| input["text"].as_str())
                .unwrap_or_default(),
            tags: &tags,
        });
        assert_eq!(
            actual,
            vector["sha256"].as_str().unwrap_or_default(),
            "vector {}",
            vector["name"]
        );
    }
}

/// Q-286：`/secure/memory/duplicate`（与 append）不带 token 或 token 不对一律拒绝。
/// 网关 token 层见 `server/tests.rs` 的 `every_gateway_route_sits_behind_the_token_layer`；
/// 这里查处理函数自己的第二道校验：判定本身，以及两个处理函数第一句就校验。
#[test]
fn duplicate_route_rejects_missing_or_wrong_token() {
    use axum::http::HeaderValue;

    let unauthorized =
        |result: Result<(), SecurityError>| matches!(result, Err(SecurityError::Unauthorized(_)));
    assert!(unauthorized(check_sidecar_token(
        "secret",
        &HeaderMap::new()
    )));
    let mut wrong = HeaderMap::new();
    wrong.insert(
        auth::SECURITY_TOKEN_HEADER,
        HeaderValue::from_static("secreT"),
    );
    assert!(unauthorized(check_sidecar_token("secret", &wrong)));
    // 宿主没配 token（空串）时，空 token 也不能通过。
    let mut empty = HeaderMap::new();
    empty.insert(auth::SECURITY_TOKEN_HEADER, HeaderValue::from_static(""));
    assert!(unauthorized(check_sidecar_token("", &empty)));
    let mut right = HeaderMap::new();
    right.insert(
        auth::SECURITY_TOKEN_HEADER,
        HeaderValue::from_static("secret"),
    );
    assert!(check_sidecar_token("secret", &right).is_ok());

    let source = include_str!("dedup.rs");
    for handler in [
        "pub(crate) async fn memory_duplicate(",
        "pub(crate) async fn memory_append(",
    ] {
        let start = source.find(handler).expect(handler);
        let body = &source[start..];
        let signature_end = body.find(") -> ").expect("handler return type");
        let open = signature_end + body[signature_end..].find('{').expect("handler body");
        assert!(
            body[open + 1..]
                .trim_start()
                .starts_with("require_sidecar_token(&state, &headers)?;"),
            "{handler} must check the sidecar token before anything else"
        );
    }
    assert!(include_str!("../../mod.rs").contains("\"/secure/memory/duplicate\""));
}
