//! 派发白名单（`dispatch_prefs`）在宿主的判定：名单里且未到期 → 同事派来的任务默认允许（`allowlisted`）；
//! 到期 → `allowlist_lapsed`（上级关系不知道时先报 `relation_unknown`）；移出、派发人已不是在职成员、
//! 不在名单 → `not_allowlisted`；垂直上级优先。快照按本机任务库隔离，到期按 UB 时钟修正后判。

use super::exec_cap_tests::external_issue;
use super::fixtures::{db, parents, AGENT, NOW};
use crate::collab_types::task_views::ShareAssignerRelation;
use crate::issues::assigner_relation::record_fetched;
use crate::issues::colleague::constants::{status, ROLE_ASSIGNEE};
use crate::issues::dispatch_allowlist::{
    is_loaded, replace, standing, view, AllowlistEntry, AllowlistSnapshot, Standing,
};
use crate::issues::exec_cap::ExecCap;
use crate::issues::exec_cap_choice::ExecDefaultReason;
use crate::issues::exec_cap_derive::derive_on;
use crate::issues::exec_cap_release::state;
use crate::issues::store::now_ms;
use rusqlite::Connection;

const SHARE: &str = "share-allowlist";
/// 派发人（接收方任务行里 `assignee_user_uuid` 记的是派发人）：带连字符、大写，判定要归一化后再比。
const ASSIGNER_ROW: &str = "0A1B2C3D-0000-4000-8000-00000000000A";
const ASSIGNER: &str = "0a1b2c3d00004000800000000000000a";
const OTHER: &str = "ffffffff00004000800000000000000f";
const MAX_ACTIVE: u32 = 200;
const HOUR_MS: i64 = 3_600_000;

/// 外部任务，并映射成本机收到的同事派任务（派发人 [`ASSIGNER_ROW`]）。
fn received_issue(conn: &mut Connection) -> String {
    let (_intake_id, issue_id) = external_issue(conn);
    conn.execute(
        "INSERT INTO issue_colleague_task (issue_id, share_uuid, request_id, role,
             assignee_user_uuid, status, status_at, created_at, updated_at)
         VALUES (?1, ?2, 'req-1', ?3, ?4, ?5, 1, 1, 1)",
        rusqlite::params![
            issue_id,
            SHARE,
            ROLE_ASSIGNEE,
            ASSIGNER_ROW,
            status::ACCEPTED
        ],
    )
    .unwrap();
    issue_id
}

fn entry(user_uuid: &str, expires_at: Option<i64>) -> AllowlistEntry {
    AllowlistEntry {
        user_uuid: user_uuid.into(),
        name: "同事".into(),
        expires_at,
        added_at: 1,
        removed: false,
        active: true,
    }
}

fn put(conn: &Connection, entries: Vec<AllowlistEntry>) {
    let snapshot = AllowlistSnapshot {
        entries,
        max_active: MAX_ACTIVE,
    };
    replace(conn, snapshot, None, now_ms());
}

fn relation_known(conn: &Connection, superior: bool) {
    let relation = ShareAssignerRelation {
        is_vertical_superior: superior,
        basis: vec![],
    };
    record_fetched(conn, SHARE, Ok(Some(&relation)), NOW).unwrap();
}

fn reason_of(conn: &Connection, issue_id: &str) -> Option<ExecDefaultReason> {
    state(conn, issue_id).unwrap().default_reason
}

fn cap_of(conn: &Connection) -> Option<ExecCap> {
    derive_on(conn, Some(AGENT), &parents(&[]), NOW).cap()
}

#[test]
fn allowlisted_assigner_defaults_to_allow_even_before_relation_is_known() {
    let (_dir, mut conn) = db();
    let issue_id = received_issue(&mut conn);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::RelationUnknown)
    );
    put(&conn, vec![entry(ASSIGNER, None)]);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::Allowlisted)
    );
    assert_eq!(cap_of(&conn), Some(ExecCap::LocalEdit));
    let json = serde_json::to_value(state(&conn, &issue_id).unwrap()).unwrap();
    assert_eq!(json["defaultReason"], "allowlisted");
    assert_eq!(json["defaultValue"], "allow");
}

#[test]
fn lapsed_entry_reports_lapsed_only_once_relation_is_known() {
    let (_dir, mut conn) = db();
    let issue_id = received_issue(&mut conn);
    put(&conn, vec![entry(ASSIGNER, Some(now_ms() - HOUR_MS))]);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::RelationUnknown)
    );
    relation_known(&conn, false);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::AllowlistLapsed)
    );
    assert_eq!(cap_of(&conn), Some(ExecCap::NoExec));
}

#[test]
fn superior_wins_over_lapsed_entry() {
    let (_dir, mut conn) = db();
    let issue_id = received_issue(&mut conn);
    put(&conn, vec![entry(ASSIGNER, Some(now_ms() - HOUR_MS))]);
    relation_known(&conn, true);
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::VerticalSuperior)
    );
}

#[test]
fn removed_inactive_and_absent_entries_are_not_allowlisted() {
    let (_dir, mut conn) = db();
    let issue_id = received_issue(&mut conn);
    relation_known(&conn, false);
    let cases = [
        AllowlistEntry {
            removed: true,
            ..entry(ASSIGNER, None)
        },
        AllowlistEntry {
            active: false,
            ..entry(ASSIGNER, None)
        },
        entry(OTHER, None),
    ];
    for case in cases {
        put(&conn, vec![case.clone()]);
        assert_eq!(
            reason_of(&conn, &issue_id),
            Some(ExecDefaultReason::NotAllowlisted),
            "{case:?}"
        );
    }
    // 移出后的到期条目也不算「已到期」：已经不在名单里了。
    put(
        &conn,
        vec![AllowlistEntry {
            removed: true,
            ..entry(ASSIGNER, Some(now_ms() - HOUR_MS))
        }],
    );
    assert_eq!(
        reason_of(&conn, &issue_id),
        Some(ExecDefaultReason::NotAllowlisted)
    );
}

#[test]
fn standing_normalizes_uuid_and_judges_expiry_at_the_boundary() {
    let (_dir, conn) = db();
    let now = now_ms();
    assert_eq!(standing(&conn, ASSIGNER_ROW, now), Standing::Absent);
    put(&conn, vec![entry(ASSIGNER, Some(now))]);
    assert_eq!(
        standing(&conn, ASSIGNER_ROW, now - 1),
        Standing::Allowlisted
    );
    assert_eq!(standing(&conn, ASSIGNER_ROW, now), Standing::Lapsed);
    assert_eq!(standing(&conn, "", now), Standing::Absent);
}

#[test]
fn server_clock_skew_corrects_expiry() {
    let (_dir, conn) = db();
    let local = now_ms();
    let snapshot = AllowlistSnapshot {
        entries: vec![entry(ASSIGNER, Some(local + 1_000))],
        max_active: MAX_ACTIVE,
    };
    replace(&conn, snapshot.clone(), Some(local), local);
    assert_eq!(standing(&conn, ASSIGNER, local), Standing::Allowlisted);
    // UB 比本机快 2 秒：按 UB 时钟已经到期。
    replace(&conn, snapshot, Some(local + 2_000), local);
    assert_eq!(standing(&conn, ASSIGNER, local), Standing::Lapsed);
    assert!(view(&conn, local).unwrap().entries[0].expired);
}

#[test]
fn view_hides_removed_and_sorts_newest_first() {
    let (_dir, conn) = db();
    assert!(!is_loaded(&conn));
    assert_eq!(view(&conn, now_ms()), None);
    let older = AllowlistEntry {
        added_at: 10,
        ..entry(ASSIGNER, None)
    };
    let newer = AllowlistEntry {
        added_at: 20,
        ..entry(OTHER, Some(now_ms() - HOUR_MS))
    };
    let gone = AllowlistEntry {
        added_at: 30,
        removed: true,
        ..entry("eeeeeeee00004000800000000000000e", None)
    };
    put(&conn, vec![older, gone, newer]);
    assert!(is_loaded(&conn));
    let listed = view(&conn, now_ms()).unwrap();
    assert_eq!(listed.max_active, MAX_ACTIVE);
    let uuids: Vec<&str> = listed
        .entries
        .iter()
        .map(|e| e.user_uuid.as_str())
        .collect();
    assert_eq!(uuids, [OTHER, ASSIGNER]);
    assert!(listed.entries[0].expired);
    assert!(!listed.entries[1].expired);
    let json = serde_json::to_value(&listed).unwrap();
    assert_eq!(json["maxActive"], MAX_ACTIVE);
    assert!(json["entries"][1]["expiresAt"].is_null());
    assert_eq!(json["entries"][0]["userUuid"], OTHER);
}

#[test]
fn snapshot_is_scoped_to_the_issue_store() {
    let (_dir, conn) = db();
    let (_other_dir, other) = db();
    put(&conn, vec![entry(ASSIGNER, None)]);
    assert_eq!(standing(&conn, ASSIGNER, now_ms()), Standing::Allowlisted);
    assert_eq!(standing(&other, ASSIGNER, now_ms()), Standing::Absent);
    assert!(!is_loaded(&other));
}
