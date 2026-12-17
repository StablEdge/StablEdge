use super::super::codes::{
    ACK_BAD_REQUEST, ACK_CONFLICT, ACK_DESKTOP_UNAVAILABLE, KB_DELETE, KB_DOC_CREATE, KB_DOC_SAVE,
    KB_FOLDER_CREATE, KB_RENAME, KB_SEARCH, KB_TEXTKB_CREATE, KB_UPLOAD,
};
use super::mock::{Hit, MockStorage, Route};
use super::{client, tokens};
use serde_json::{json, Value};

const DOC: &str = "0123456789abcdef0123456789abcdef";
const PARENT: &str = "fedcba9876543210fedcba9876543210";
const NEW: &str = "11111111111111111111111111111111";
const STORAGE: &str = "/api/v1/storage";
const DOCUMENTS: &str = "/api/v1/storage/documents";
const OBJECTS: &str = "/api/v1/storage/objects";
const DELETE: &str = "/api/v1/storage/object";

fn route(value: Value) -> Route {
    serde_json::from_value(value).unwrap()
}

fn ok(data: Value) -> Value {
    json!({"code": 0, "message": "ok", "data": data})
}

fn detail(uuid: &str, data: Value) -> Route {
    route(json!({
        "method": "GET", "path": format!("{STORAGE}/{uuid}"), "status": 200, "json": ok(data)
    }))
}

fn object(uuid: &str, name: &str, kind: &str) -> Value {
    json!({"uuid": uuid, "name": name, "object_kind": kind, "is_dir": kind == "folder"})
}

fn writable(mut value: Value) -> Value {
    value["capabilities"] = json!({"can_update": true, "can_delete": true});
    value
}

fn sent<'a>(hits: &'a [Hit], method: &str) -> Vec<&'a Hit> {
    hits.iter().filter(|hit| hit.method == method).collect()
}

async fn write(mock: &MockStorage, kind: &str, body: Value) -> Result<Value, (String, Value)> {
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    kb.kb_write(kind, &body)
        .await
        .map_err(|error| (error.code.to_string(), json!(error.message)))
}

#[tokio::test]
async fn folder_create_posts_the_folder_and_refetches_capabilities() {
    let mock = MockStorage::start(vec![
        route(json!({
            "method": "POST", "path": STORAGE, "status": 200,
            "body_has": {"object_kind": "folder", "name": "资料", "parent_uuid": PARENT},
            "json": ok(object(NEW, "资料", "folder"))
        })),
        detail(NEW, writable(object(NEW, "资料", "folder"))),
    ])
    .await;
    let body = json!({"parent_uuid": PARENT, "name": "  资料 "});
    let reply = write(&mock, KB_FOLDER_CREATE, body).await.unwrap();
    assert_eq!(reply["object"]["uuid"], NEW);
    assert_eq!(reply["object"]["is_dir"], true);
    assert_eq!(reply["object"]["can_write"], true);
    let hits = mock.hits();
    assert!(sent(&hits, "POST")[0].body.get("content_md").is_none());
}

#[tokio::test]
async fn written_object_is_used_when_the_refetch_fails() {
    let mock = MockStorage::start(vec![route(json!({
        "method": "POST", "path": STORAGE, "status": 200,
        "json": ok(object(NEW, "资料", "folder"))
    }))])
    .await;
    let body = json!({"parent_uuid": PARENT, "name": "资料"});
    let reply = write(&mock, KB_FOLDER_CREATE, body).await.unwrap();
    assert_eq!(reply["object"]["name"], "资料");
    assert_eq!(reply["object"]["can_write"], false);
    assert_eq!(reply["object"]["can_delete"], false);
}

#[tokio::test]
async fn missing_fields_are_bad_requests_without_a_message_or_a_request() {
    let mock = MockStorage::start(Vec::new()).await;
    let cases = [
        (
            KB_FOLDER_CREATE,
            json!({"parent_uuid": PARENT, "name": "   "}),
        ),
        (KB_FOLDER_CREATE, json!({"name": "a"})),
        (KB_RENAME, json!({"object_uuid": DOC})),
        (KB_DELETE, json!({"object_uuid": 7})),
        (KB_DOC_SAVE, json!({"object_uuid": DOC})),
        (KB_DOC_SAVE, json!({"object_uuid": DOC, "markdown": null})),
        (
            KB_DOC_SAVE,
            json!({"object_uuid": DOC, "markdown": "x", "base_updated_at": 1}),
        ),
        (
            KB_DOC_CREATE,
            json!({"parent_uuid": PARENT, "name": "a", "markdown": null}),
        ),
        (
            KB_DOC_CREATE,
            json!({"parent_uuid": PARENT, "name": "a", "markdown": 1}),
        ),
        (KB_TEXTKB_CREATE, json!({"entry_uuid": PARENT})),
        (KB_UPLOAD, json!({"parent_uuid": PARENT})),
        (
            KB_UPLOAD,
            json!({"parent_uuid": PARENT, "file": {"path": "/x"}}),
        ),
        (KB_UPLOAD, json!({"file": {"path": "/x", "name": "x"}})),
    ];
    for (kind, body) in cases {
        let error = write(&mock, kind, body.clone()).await.unwrap_err();
        let expected = (ACK_BAD_REQUEST.to_string(), Value::Null);
        assert_eq!(error, expected, "{kind} {body}");
    }
    assert!(mock.hits().is_empty());
}

#[tokio::test]
async fn rename_is_refused_for_files_before_patching() {
    let mock = MockStorage::start(vec![detail(DOC, object(DOC, "a.pdf", "file"))]).await;
    let body = json!({"object_uuid": DOC, "name": "b"});
    let error = write(&mock, KB_RENAME, body).await.unwrap_err();
    let message = json!("rename not supported for files and folders");
    assert_eq!(error, (ACK_BAD_REQUEST.to_string(), message));
    assert_eq!(mock.hits().len(), 1);
}

#[tokio::test]
async fn rename_patches_the_trimmed_name() {
    let mock = MockStorage::start(vec![
        detail(DOC, writable(object(DOC, "周报", "doc"))),
        route(json!({
            "method": "PATCH", "path": DOCUMENTS, "status": 200,
            "body_has": {"op": "rename", "object_uuid": DOC, "name": "月报"},
            "json": ok(object(DOC, "月报", "doc"))
        })),
    ])
    .await;
    let body = json!({"object_uuid": DOC, "name": " 月报\n"});
    let reply = write(&mock, KB_RENAME, body).await.unwrap();
    assert_eq!(reply["object"]["object_kind"], "doc");
    assert_eq!(sent(&mock.hits(), "PATCH").len(), 1);
}

#[tokio::test]
async fn rename_rejects_names_over_255_units_after_the_kind_check() {
    let mock = MockStorage::start(vec![detail(DOC, object(DOC, "周报", "doc"))]).await;
    let body = json!({"object_uuid": DOC, "name": "a".repeat(256)});
    let error = write(&mock, KB_RENAME, body).await.unwrap_err();
    let message = json!("name length must be 1-255 after trim");
    assert_eq!(error, (ACK_BAD_REQUEST.to_string(), message));
    assert_eq!(mock.hits().len(), 1);
}

#[tokio::test]
async fn delete_refuses_folders_and_deletes_files() {
    let mock = MockStorage::start(vec![detail(PARENT, object(PARENT, "资料", "folder"))]).await;
    let error = write(&mock, KB_DELETE, json!({"object_uuid": PARENT}))
        .await
        .unwrap_err();
    let message = json!("delete not supported for folders");
    assert_eq!(error, (ACK_BAD_REQUEST.to_string(), message));
    assert_eq!(mock.hits().len(), 1);

    let mock = MockStorage::start(vec![
        detail(DOC, object(DOC, "a.pdf", "file")),
        route(json!({
            "method": "DELETE", "path": DELETE, "status": 200,
            "query_has": {"object_uuid": DOC}, "json": ok(Value::Null)
        })),
    ])
    .await;
    let reply = write(&mock, KB_DELETE, json!({"object_uuid": DOC}))
        .await
        .unwrap();
    assert_eq!(reply, json!({}));
    assert_eq!(sent(&mock.hits(), "DELETE").len(), 1);
}

#[tokio::test]
async fn doc_save_reports_a_conflict_when_the_base_version_moved() {
    let doc = json!({"uuid": DOC, "name": "周报", "object_kind": "doc", "updated_at": "t2"});
    let mock = MockStorage::start(vec![detail(DOC, doc)]).await;
    let body = json!({"object_uuid": DOC, "markdown": "# new", "base_updated_at": "t1"});
    let error = write(&mock, KB_DOC_SAVE, body).await.unwrap_err();
    let message = json!("document was changed elsewhere");
    assert_eq!(error, (ACK_CONFLICT.to_string(), message));
    assert!(sent(&mock.hits(), "PATCH").is_empty());
}

#[tokio::test]
async fn doc_save_updates_content_and_returns_the_new_version() {
    let doc = json!({"uuid": DOC, "name": "周报", "object_kind": "doc", "updated_at": "t1"});
    let mock = MockStorage::start(vec![
        detail(DOC, doc),
        route(json!({
            "method": "PATCH", "path": DOCUMENTS, "status": 200,
            "body_has": {"op": "update_content", "object_uuid": DOC, "content_md": "# new"},
            "body_lacks": ["expected_content_updated_at", "name"],
            "json": ok(json!({"uuid": DOC, "updated_at": "t3"}))
        })),
    ])
    .await;
    for base in [json!("t1"), Value::Null] {
        let body = json!({"object_uuid": DOC, "markdown": "# new", "base_updated_at": base});
        let reply = write(&mock, KB_DOC_SAVE, body).await.unwrap();
        assert_eq!(reply, json!({"updated_at": "t3"}));
    }
}

#[tokio::test]
async fn doc_save_refuses_uploaded_files() {
    let mock = MockStorage::start(vec![detail(DOC, object(DOC, "a.pdf", "file"))]).await;
    let body = json!({"object_uuid": DOC, "markdown": ""});
    let error = write(&mock, KB_DOC_SAVE, body).await.unwrap_err();
    let message = json!("not a text document");
    assert_eq!(error, (ACK_BAD_REQUEST.to_string(), message));
}

#[tokio::test]
async fn doc_create_sends_content_only_when_given() {
    let mock = MockStorage::start(vec![
        route(json!({
            "method": "POST", "path": STORAGE, "status": 200,
            "body_has": {"object_kind": "doc", "name": "周报", "parent_uuid": PARENT},
            "json": ok(object(NEW, "周报", "doc"))
        })),
        detail(NEW, writable(object(NEW, "周报", "doc"))),
    ])
    .await;
    let bare = json!({"parent_uuid": PARENT, "name": "周报"});
    let reply = write(&mock, KB_DOC_CREATE, bare).await.unwrap();
    assert_eq!(reply["object"]["can_delete"], true);
    let full = json!({"parent_uuid": PARENT, "name": "周报", "markdown": "# a"});
    write(&mock, KB_DOC_CREATE, full).await.unwrap();
    let hits = mock.hits();
    let posts = sent(&hits, "POST");
    assert!(posts[0].body.get("content_md").is_none());
    assert_eq!(posts[1].body["content_md"], "# a");
}

#[tokio::test]
async fn doc_create_checks_the_parent_uuid_before_sending() {
    let mock = MockStorage::start(Vec::new()).await;
    let body = json!({"parent_uuid": "p", "name": "周报"});
    let error = write(&mock, KB_DOC_CREATE, body).await.unwrap_err();
    let message = json!("parent_uuid must be a 32-character hex uuid");
    assert_eq!(error, (ACK_BAD_REQUEST.to_string(), message));
    assert!(mock.hits().is_empty());
}

fn container_lookup(items: Value) -> Route {
    let total = items.as_array().map_or(0, Vec::len);
    route(json!({
        "method": "GET", "path": OBJECTS, "status": 200,
        "query_has": {"parent_uuid": PARENT, "object_kind": "folder", "name": "文本知识库"},
        "json": ok(json!({"items": items, "total": total}))
    }))
}

fn create_folder(parent: &str, name: &str, uuid: &str) -> Route {
    route(json!({
        "method": "POST", "path": STORAGE, "status": 200,
        "body_has": {"object_kind": "folder", "name": name, "parent_uuid": parent},
        "json": ok(object(uuid, name, "folder"))
    }))
}

#[tokio::test]
async fn textkb_create_reuses_an_existing_container() {
    let mock = MockStorage::start(vec![
        container_lookup(json!([object(DOC, "文本知识库", "folder")])),
        create_folder(DOC, "产品手册", NEW),
    ])
    .await;
    let body = json!({"entry_uuid": PARENT, "name": "产品手册"});
    let reply = write(&mock, KB_TEXTKB_CREATE, body).await.unwrap();
    assert_eq!(reply, json!({"kb": {"uuid": NEW, "name": "产品手册"}}));
    assert_eq!(sent(&mock.hits(), "POST").len(), 1);
}

#[tokio::test]
async fn textkb_create_makes_the_container_first_when_missing() {
    // 模糊匹配命中的同名前缀目录不算容器。
    let mock = MockStorage::start(vec![
        container_lookup(json!([object(NEW, "文本知识库备份", "folder")])),
        create_folder(PARENT, "文本知识库", DOC),
        create_folder(DOC, "产品手册", NEW),
    ])
    .await;
    let body = json!({"entry_uuid": PARENT, "name": "产品手册"});
    let reply = write(&mock, KB_TEXTKB_CREATE, body).await.unwrap();
    assert_eq!(reply["kb"]["uuid"], NEW);
    let hits = mock.hits();
    let posts = sent(&hits, "POST");
    assert_eq!(posts.len(), 2);
    assert_eq!(posts[0].body["name"], "文本知识库");
    assert_eq!(posts[1].body["parent_uuid"], DOC);
}

#[tokio::test]
async fn signed_out_and_unknown_frames_send_nothing() {
    let mock = MockStorage::start(Vec::new()).await;
    let signed_out = client(&mock.base, false, &tokens(&["t1"]));
    let body = json!({"object_uuid": DOC});
    let error = signed_out.kb_write(KB_DELETE, &body).await.unwrap_err();
    assert_eq!(error.code, ACK_DESKTOP_UNAVAILABLE);
    let error = write(&mock, "kb.move", body).await.unwrap_err();
    assert_eq!(error, (ACK_BAD_REQUEST.to_string(), json!("unsupported")));
    assert!(mock.hits().is_empty());
}

#[tokio::test]
async fn a_write_that_ran_invalidates_the_search_index() {
    let empty = ok(json!({"items": [], "total": 0}));
    let mock = MockStorage::start(vec![
        container_lookup(json!([])),
        route(json!({"method": "POST", "path": DOCUMENTS, "status": 200, "json": empty})),
    ])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    let search = json!({"query": "周报", "entry_uuid": PARENT});
    let lookups = || sent(&mock.hits(), "GET").len();
    kb.kb_read(KB_SEARCH, &search).await.unwrap();
    kb.kb_read(KB_SEARCH, &search).await.unwrap();
    assert_eq!(lookups(), 1, "second search uses the cached index");
    kb.kb_write("kb.move", &json!({})).await.unwrap_err();
    kb.kb_read(KB_SEARCH, &search).await.unwrap();
    assert_eq!(lookups(), 1, "unknown frames do not invalidate");
    kb.kb_write(KB_DELETE, &json!({})).await.unwrap_err();
    kb.kb_read(KB_SEARCH, &search).await.unwrap();
    assert_eq!(lookups(), 2, "a handler that ran invalidates");
}
