//! 预登记的 `request_id` 格式：新 id 是 32 位十六进制；旧版 `req_` 前缀的 id 不再沿用。

use super::*;
use crate::issues::colleague::constants::TASK_REQUEST_ID_HEX32_PATTERN;
use crate::issues::model::{Activity, AssigneeKind, IssueSource, Phase, ReviewerKind};
use crate::issues::store::migrate;

const ISSUE: &str = "issue-1";
const PRINT: &str = "print-1";
const NOW: i64 = 1_000;
const LEGACY_ID: &str = "req_0123456789abcdef0123456789abcdef";
const HEX_ID: &str = "0123456789abcdef0123456789abcdef";
const UUID_ID: &str = "0f9a6c1e-3a2b-4c5d-8e7f-001122334455";
const OLD_SHARE: &str = "s-old";
const HEX32_LEN: usize = 32;
const ISSUE_TITLE: &str = "派给同事";
const ISSUE_TEXT: &str = "";
const ISSUE_PRIORITY: i64 = 1;
const MERGE_ON_ACCEPT: bool = false;

/// 走完整迁移建库：`issue_colleague_dispatch.issue_id` 外键指向 `issue (id)`，
/// 而 SQLite（rusqlite bundled）默认开着外键检查，只建预登记表时写入会报 `no such table`。
fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    conn
}

/// 预登记要挂在一条已有任务上（外键），先放一条本人负责的最简任务。
fn insert_issue(conn: &Connection) {
    conn.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, source, assignee_kind,
             reviewer_kind, merge_on_accept, phase, activity, activity_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?11)",
        rusqlite::params![
            ISSUE,
            ISSUE_TITLE,
            ISSUE_TEXT,
            ISSUE_PRIORITY,
            IssueSource::Manual.as_str(),
            AssigneeKind::SelfUser.as_str(),
            ReviewerKind::Human.as_str(),
            MERGE_ON_ACCEPT,
            Phase::Open.as_str(),
            Activity::Idle.as_str(),
            NOW,
        ],
    )
    .unwrap();
}

fn seeded(request_id: &str) -> Connection {
    let conn = conn();
    insert_issue(&conn);
    put(&conn, ISSUE, request_id, PRINT, NOW).unwrap();
    conn
}

#[test]
fn fresh_id_is_lowercase_hex32() {
    let id = fresh_request_id();
    assert_eq!(id.len(), HEX32_LEN);
    assert!(id
        .chars()
        .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)));
    assert!(is_valid_request_id(&id));
    assert_ne!(id, fresh_request_id());
}

/// 对齐 UB task.request_id 校验：新 id 用 UB 的那条正则常量验。
#[test]
fn fresh_id_matches_ub_hex32_pattern() {
    let hex32 = Regex::new(TASK_REQUEST_ID_HEX32_PATTERN).unwrap();
    for _ in 0..HEX32_LEN {
        let id = fresh_request_id();
        assert!(hex32.is_match(&id), "不合 UB 格式: {id}");
    }
}

#[test]
fn validator_accepts_lowercase_hex32_and_uuid_only() {
    assert!(is_valid_request_id(HEX_ID));
    assert!(!is_valid_request_id(&HEX_ID.to_uppercase()));
    assert!(!is_valid_request_id(&UUID_ID.to_uppercase()));
    assert!(is_valid_request_id(UUID_ID));
    assert!(!is_valid_request_id(LEGACY_ID));
    assert!(!is_valid_request_id(""));
    assert!(!is_valid_request_id(&HEX_ID[1..]));
    assert!(!is_valid_request_id(&format!("{HEX_ID}0")));
}

#[test]
fn legacy_prefixed_id_is_not_reused() {
    let conn = seeded(LEGACY_ID);
    let fresh = fresh_request_id();
    let reserved = reserve(&conn, ISSUE, PRINT, &fresh, NOW).unwrap();
    assert_eq!(
        reserved,
        Reserved::Ready {
            request_id: fresh.clone(),
            reused: false,
        }
    );
    assert_eq!(get(&conn, ISSUE).unwrap().unwrap().request_id, fresh);
}

/// 旧 `req_` id 且预登记已带 share_uuid：先要求撤回旧 share（预登记原样不动），
/// 撤回后删掉预登记，再预登记才换成新的 32 位十六进制 id。
#[test]
fn legacy_id_with_known_share_revokes_first_then_takes_fresh_hex32() {
    let conn = seeded(LEGACY_ID);
    mark_created(&conn, ISSUE, OLD_SHARE).unwrap();
    let fresh = fresh_request_id();
    let first = reserve(&conn, ISSUE, PRINT, &fresh, NOW).unwrap();
    assert_eq!(
        first,
        Reserved::RevokeFirst {
            share_uuid: OLD_SHARE.to_owned(),
        }
    );
    let kept = get(&conn, ISSUE).unwrap().unwrap();
    assert_eq!(kept.request_id, LEGACY_ID);
    assert_eq!(kept.share_uuid.as_deref(), Some(OLD_SHARE));
    // 命令层撤回成功后删预登记。
    clear(&conn, ISSUE).unwrap();
    assert!(get(&conn, ISSUE).unwrap().is_none());
    let second = reserve(&conn, ISSUE, PRINT, &fresh, NOW).unwrap();
    assert_eq!(
        second,
        Reserved::Ready {
            request_id: fresh.clone(),
            reused: false,
        }
    );
    let stored = get(&conn, ISSUE).unwrap().unwrap();
    assert_eq!(stored.request_id, fresh);
    assert_eq!(stored.share_uuid, None);
    assert!(Regex::new(TASK_REQUEST_ID_HEX32_PATTERN)
        .unwrap()
        .is_match(&stored.request_id));
}

#[test]
fn valid_old_id_with_same_fingerprint_is_reused() {
    for old in [HEX_ID, UUID_ID] {
        let conn = seeded(old);
        let reserved = reserve(&conn, ISSUE, PRINT, &fresh_request_id(), NOW).unwrap();
        assert_eq!(
            reserved,
            Reserved::Ready {
                request_id: old.to_owned(),
                reused: true,
            }
        );
    }
}
