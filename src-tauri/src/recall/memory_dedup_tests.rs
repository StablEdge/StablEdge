use super::*;
use crate::recall::generated_memory_contract::MemorySource;
use crate::storage::db::open_user_db;
use serde_json::Value;

const NEAR_STORED: &str = "子代理一律后台派发不传wait等于true派发后继续做别的事情排队时当场告诉用户并且代码层删掉wait改为根本修法一轮结束前等本轮后台子代理回来";
const NEAR_PROBE: &str = "子代理一律后台派发不传wait等于true派发后继续做别的事情排队时当场告诉用户并且代码层删掉wait改为根本修法一轮结束前等本轮后台子代理回到";
/// 二元组相似度约 0.85：低于正文阈值，只有标题相同时才算相近。
const TITLED_STORED: &str = "发布规则\n发布前先打标签再推送远端仓库并在群里通知所有人确认";
const TITLED_PROBE: &str = "发布前先打标签再推送远端仓库并在群里告知所有人确认";

fn db() -> (tempfile::TempDir, rusqlite::Connection) {
    let root = tempfile::tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    (root, conn)
}

fn store(conn: &mut rusqlite::Connection, workspace: Option<&str>, text: &str) -> String {
    let scope = if workspace.is_some() {
        MemoryScope::Project
    } else {
        MemoryScope::User
    };
    crate::recall::memory::append(conn, scope, workspace, text, &[], MemorySource::Agent, None)
        .unwrap()
        .id
}

fn probe<'a>(workspace: Option<&'a str>, title: Option<&'a str>, text: &'a str) -> DedupProbe<'a> {
    DedupProbe {
        scope: if workspace.is_some() {
            MemoryScope::Project
        } else {
            MemoryScope::User
        },
        workspace_uuid: workspace,
        kind: MemoryKind::Experience,
        title,
        text,
    }
}

#[test]
fn normalization_matches_contract_vectors() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../protocol/recall-v1/memory-dedup-vectors.json");
    let vectors: Vec<Value> =
        serde_json::from_str(&std::fs::read_to_string(path).expect("dedup fixture"))
            .expect("valid dedup fixture");
    assert!(!vectors.is_empty());
    for vector in vectors {
        let name = vector["name"].as_str().unwrap_or_default();
        let text = vector["text"].as_str().unwrap_or_default();
        let kind = crate::recall::memory_kind::parse_kind(vector["kind"].as_str().unwrap())
            .expect("vector kind");
        assert_eq!(
            normalize_text(text),
            vector["normalized"].as_str().unwrap(),
            "{name}"
        );
        assert_eq!(
            norm_hash(kind, text),
            vector["sha256"].as_str().unwrap(),
            "{name}"
        );
    }
}

#[test]
fn hash_separates_kinds() {
    assert_ne!(
        norm_hash(MemoryKind::Deep, "同一句话"),
        norm_hash(MemoryKind::Experience, "同一句话")
    );
}

#[test]
fn exact_duplicate_ignores_markdown_case_and_trailing_punctuation() {
    let (_root, mut conn) = db();
    let id = store(&mut conn, None, "- **发布前**先打 `tag`");
    let found = find_duplicate(&conn, &probe(None, None, "发布前先打 TAG。"))
        .unwrap()
        .expect("exact duplicate");
    assert_eq!(found.id, id);
    assert_eq!(found.match_kind, DuplicateMatch::Exact);
    assert_eq!(found.revision, 1);
}

#[test]
fn duplicates_are_scoped_to_scope_workspace_and_kind() {
    let (_root, mut conn) = db();
    store(&mut conn, Some("ws-a"), "先对齐数据结构再开工");
    assert!(
        find_duplicate(&conn, &probe(Some("ws-b"), None, "先对齐数据结构再开工"))
            .unwrap()
            .is_none()
    );
    assert!(
        find_duplicate(&conn, &probe(None, None, "先对齐数据结构再开工"))
            .unwrap()
            .is_none()
    );
    let mut deep = probe(Some("ws-a"), None, "先对齐数据结构再开工");
    deep.kind = MemoryKind::Deep;
    assert!(find_duplicate(&conn, &deep).unwrap().is_none());
    assert!(
        find_duplicate(&conn, &probe(Some("ws-a"), None, "先对齐数据结构再开工"))
            .unwrap()
            .is_some()
    );
}

#[test]
fn near_duplicate_reports_similarity_without_blocking() {
    let (_root, mut conn) = db();
    let id = store(&mut conn, None, NEAR_STORED);
    let found = find_duplicate(&conn, &probe(None, None, NEAR_PROBE))
        .unwrap()
        .expect("near duplicate");
    assert_eq!(found.id, id);
    assert_eq!(found.match_kind, DuplicateMatch::Near);
    assert!(found.similarity >= MEMORY_DEDUP_SIMILARITY && found.similarity < 1.0);
}

#[test]
fn same_experience_title_lowers_the_near_threshold() {
    let (_root, mut conn) = db();
    store(&mut conn, None, TITLED_STORED);
    let stored_title = crate::recall::memory_kind::derive_title(TITLED_STORED);
    let body = format!("{stored_title}\n{TITLED_PROBE}");
    assert!(
        find_duplicate(&conn, &probe(None, Some("别的标题"), &body))
            .unwrap()
            .is_none(),
        "different title keeps the strict threshold"
    );
    let found = find_duplicate(&conn, &probe(None, Some(&stored_title), &body))
        .unwrap()
        .expect("same title near duplicate");
    assert_eq!(found.match_kind, DuplicateMatch::Near);
    assert!(found.similarity >= MEMORY_DEDUP_TITLE_SIMILARITY);
}

#[test]
fn unrelated_text_is_not_a_duplicate() {
    let (_root, mut conn) = db();
    store(&mut conn, None, "发布前先打标签再推送远端仓库");
    assert!(
        find_duplicate(&conn, &probe(None, None, "截图要附带PNG并登记产出物"))
            .unwrap()
            .is_none()
    );
}

fn entry() -> MemoryEntry {
    MemoryEntry {
        schema_version: 2,
        id: "mem-1".into(),
        scope: MemoryScope::User,
        kind: MemoryKind::Experience,
        workspace_uuid: None,
        title: "发布规则".into(),
        text: "发布前先打 tag".into(),
        tags: vec!["release".into()],
        source: MemorySource::Agent,
        source_ref: None,
        created_at: 1,
        updated_at: 2,
    }
}

#[test]
fn update_with_identical_content_is_unchanged() {
    let tags = ["Release ".to_string()];
    let change = |text, kind, title| MemoryChange {
        kind,
        title,
        text,
        tags: &tags,
    };
    let current = entry();
    assert!(is_unchanged(
        &current,
        &change("  发布前先打 tag \n", None, None)
    ));
    assert!(is_unchanged(
        &current,
        &change(
            "发布前先打 tag",
            Some(MemoryKind::Experience),
            Some("发布规则")
        )
    ));
    assert!(!is_unchanged(
        &current,
        &change("发布前先打 TAG", None, None)
    ));
    assert!(!is_unchanged(
        &current,
        &change("发布前先打 tag", Some(MemoryKind::Deep), None)
    ));
    assert!(!is_unchanged(
        &current,
        &change("发布前先打 tag", None, Some("新标题"))
    ));
    let no_tags = MemoryChange {
        kind: None,
        title: None,
        text: "发布前先打 tag",
        tags: &[],
    };
    assert!(!is_unchanged(&current, &no_tags));
}
