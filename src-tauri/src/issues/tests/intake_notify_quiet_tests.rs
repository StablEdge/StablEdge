//! 外部任务折叠（Q332）的读路径：`service::listing` 给每条算 `notify_quiet`、给出
//! `quiet_pending_count`；名单变了已入列的单立即改变状态；内部人员的单永远不折叠；
//! 名单不改 `actor_trust` 与 `cap_tier`；「提醒此人」的 id 只从记录里取。

use super::fixtures::{db, NOW};
use super::intake_fixtures::{queued_id, save, submit, trigger};
use super::intake_public_fixtures::{
    public_settings, stranger_issue, submit_now, STRANGER, STRANGER_ID,
};
use crate::issues::codes::{ISSUE_INTAKE_ACTOR_ID_MISSING, ISSUE_INTAKE_NOT_EXTERNAL};
use crate::issues::intake::notify_watch::NotifyWatchEntry;
use crate::issues::intake::public_types::ActorTrust;
use crate::issues::intake::service;
use crate::issues::intake::settings::{self, IntakeSettings};
use crate::issues::intake::types::{IntakeItem, IntakeMode, IntakeSource, IntakeStrength};
use rusqlite::Connection;

fn watching(id: &str) -> IntakeSettings {
    let mut s = public_settings(IntakeMode::Observe);
    s.notify_watch = vec![NotifyWatchEntry {
        source: IntakeSource::Github,
        id: id.into(),
        login: "someone-else".into(),
    }];
    s
}

fn item(conn: &Connection, id: &str) -> IntakeItem {
    service::listing(conn, false)
        .unwrap()
        .items
        .into_iter()
        .find(|i| i.id == id)
        .expect("列表里应有这一条")
}

#[test]
fn empty_watch_folds_every_external_item_but_not_members() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let external = queued_id(submit_now(
        &mut conn,
        stranger_issue(7, STRANGER, Some(STRANGER_ID)),
    ));
    let member = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));

    let listing = service::listing(&conn, false).unwrap();
    assert_eq!(listing.pending_count, 2, "总数语义不变");
    assert_eq!(listing.quiet_pending_count, 1);
    assert!(item(&conn, &external).notify_quiet);
    assert!(!item(&conn, &member).notify_quiet);
}

#[test]
fn watched_numeric_id_is_not_folded_even_if_login_differs() {
    let (_dir, mut conn) = db();
    save(&conn, &watching(STRANGER_ID));
    let id = queued_id(submit_now(
        &mut conn,
        stranger_issue(7, STRANGER, Some(STRANGER_ID)),
    ));
    let listing = service::listing(&conn, false).unwrap();
    assert_eq!(listing.quiet_pending_count, 0);
    assert!(!item(&conn, &id).notify_quiet);
}

#[test]
fn login_only_external_item_is_always_folded() {
    let (_dir, mut conn) = db();
    // 同一个人已在名单里（按 id），但这条只带了 login、没有 id：不按 login 匹配，照样折叠。
    save(&conn, &watching(STRANGER_ID));
    let id = queued_id(submit_now(&mut conn, stranger_issue(8, STRANGER, None)));
    assert!(item(&conn, &id).notify_quiet);
    assert_eq!(
        service::listing(&conn, false).unwrap().quiet_pending_count,
        1
    );
}

#[test]
fn changing_the_watch_list_flips_already_queued_items() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let id = queued_id(submit_now(
        &mut conn,
        stranger_issue(7, STRANGER, Some(STRANGER_ID)),
    ));
    let before = item(&conn, &id);
    assert!(before.notify_quiet);

    save(&conn, &watching(STRANGER_ID));
    let after = item(&conn, &id);
    assert!(!after.notify_quiet);
    // 名单只管提醒：可信度与档位不变。
    assert_eq!(after.actor_trust, ActorTrust::External);
    assert_eq!(after.cap_tier, before.cap_tier);
}

#[test]
fn set_notify_watch_takes_id_from_the_record_and_can_remove_it() {
    let (_dir, mut conn) = db();
    let base = public_settings(IntakeMode::Observe);
    save(&conn, &base);
    let first = queued_id(submit_now(
        &mut conn,
        stranger_issue(7, STRANGER, Some(STRANGER_ID)),
    ));
    let second = queued_id(submit_now(
        &mut conn,
        stranger_issue(9, STRANGER, Some(STRANGER_ID)),
    ));

    let watched = service::set_notify_watch(&conn, &first, true, NOW).unwrap();
    assert!(!watched.notify_quiet);
    let stored = settings::load(&conn).unwrap();
    assert_eq!(
        stored.notify_watch,
        vec![NotifyWatchEntry {
            source: IntakeSource::Github,
            id: STRANGER_ID.into(),
            login: STRANGER.into(),
        }]
    );
    // 名单是全局的：同一个人的另一条也不再折叠；准入白名单与其它设置不变。
    assert!(!item(&conn, &second).notify_quiet);
    assert_eq!(stored.allowlist, base.allowlist);
    assert_eq!(watched.actor_trust, ActorTrust::External);

    // 重复加入是幂等的；移除后两条都重新折叠。
    service::set_notify_watch(&conn, &first, true, NOW).unwrap();
    assert_eq!(settings::load(&conn).unwrap().notify_watch.len(), 1);
    assert!(
        service::set_notify_watch(&conn, &second, false, NOW)
            .unwrap()
            .notify_quiet
    );
    assert!(settings::load(&conn).unwrap().notify_watch.is_empty());
    assert!(item(&conn, &first).notify_quiet);
}

#[test]
fn set_notify_watch_rejects_members_and_login_only_items() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let member = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));
    let login_only = queued_id(submit_now(&mut conn, stranger_issue(8, STRANGER, None)));

    let err = service::set_notify_watch(&conn, &member, true, NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_INTAKE_NOT_EXTERNAL);
    let err = service::set_notify_watch(&conn, &login_only, true, NOW).unwrap_err();
    assert_eq!(err.code, ISSUE_INTAKE_ACTOR_ID_MISSING);
    assert!(settings::load(&conn).unwrap().notify_watch.is_empty());
}

/// 设置页保存走 `settings::save`：名单里的 id 必须是数字，不接受任意字符串。
#[test]
fn settings_save_rejects_non_numeric_watch_ids() {
    let (_dir, conn) = db();
    let mut s = public_settings(IntakeMode::Observe);
    s.notify_watch = vec![NotifyWatchEntry {
        source: IntakeSource::Github,
        id: STRANGER.into(),
        login: STRANGER.into(),
    }];
    assert!(settings::save(&conn, &s, NOW).is_err());
}
