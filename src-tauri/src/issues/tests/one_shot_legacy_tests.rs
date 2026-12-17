//! Q196 旧数据：旧版本给外部交接任务补签的长期越档授权在打开库时撤回，按原外部授权的档位补签；
//! 只追加、可重复执行（第二次什么都不写）；本人任务不动。

use super::fixtures::{create, db, gate_check, mine, NOW};
use super::one_shot_tests::handoff_with;
use crate::issues::audit;
use crate::issues::constants::{
    BASIS_PATH_ESCALATION, BASIS_RULE_SELF_APPROVED, HISTORY_ACTOR_SELF,
};
use crate::issues::mandate::{
    self, Actor, ActorKind, Basis, Grant, Policy, REVOKE_ONE_SHOT_MIGRATION,
};
use crate::issues::one_shot_legacy::{migrate, revocations, run};
use crate::issues::tier::Tier;
use rusqlite::Connection;

/// 旧版本 `approve_tier` 写下的那种授权：本人、`escalation_approval`。
fn legacy_approval(conn: &Connection, issue_id: &str, tier: Tier) {
    let grant = Grant {
        actor: Actor::SelfUser,
        explicit: true,
        max_tier: tier,
        basis: Basis {
            path: BASIS_PATH_ESCALATION.to_owned(),
            rule: BASIS_RULE_SELF_APPROVED.to_owned(),
            initiator: HISTORY_ACTOR_SELF.to_owned(),
        },
        scope_note: tier.as_str().to_owned(),
    };
    mandate::grant(conn, issue_id, &grant, &Policy::current(), NOW).unwrap();
}

fn passes(conn: &Connection, tier: Tier) -> bool {
    gate_check(
        conn,
        &mine(),
        tier,
        "git commit -m x",
        &Policy::current(),
        NOW,
    )
    .unwrap()
    .is_ok()
}

fn audit_rows(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM issue_audit", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn legacy_long_term_approval_is_revoked_and_original_regranted() {
    let (_dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    legacy_approval(&conn, &issue_id, Tier::Commit);
    assert!(passes(&conn, Tier::Commit), "迁移前旧授权一直放行");

    let touched = run(&mut conn, &Policy::current(), NOW).unwrap();
    assert_eq!(touched, vec![issue_id.clone()]);
    assert_eq!(revocations(&conn, &issue_id, REVOKE_ONE_SHOT_MIGRATION), 1);
    let latest = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert!(!latest.revoked);
    assert_eq!(latest.max_tier, Tier::LocalEdit, "按原外部授权的档位补签");
    assert!(matches!(latest.actor, Actor::SourcePerson(_)));
    assert!(!passes(&conn, Tier::Commit), "外部越档不再自动放行");
    assert_eq!(
        audit::count(&conn, &issue_id, audit::KIND_ONE_SHOT_GRANTED).unwrap(),
        0,
        "迁移不发一次性放行"
    );
}

#[test]
fn second_run_writes_nothing() {
    let (_dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    legacy_approval(&conn, &issue_id, Tier::PushPr);
    run(&mut conn, &Policy::current(), NOW).unwrap();
    let audits = audit_rows(&conn);
    let mandates: i64 = conn
        .query_row("SELECT COUNT(*) FROM issue_mandate", [], |row| row.get(0))
        .unwrap();
    assert!(run(&mut conn, &Policy::current(), NOW).unwrap().is_empty());
    assert_eq!(audit_rows(&conn), audits);
    let after: i64 = conn
        .query_row("SELECT COUNT(*) FROM issue_mandate", [], |row| row.get(0))
        .unwrap();
    assert_eq!(after, mandates);
}

/// 第一次打开库（`service::open`，本进程对这个目录第一次）时就迁移，旧授权不再放行。
#[test]
fn first_open_migrates() {
    let (dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    legacy_approval(&conn, &issue_id, Tier::Commit);
    drop(conn);
    let conn = crate::issues::service::open(dir.path()).unwrap();
    assert_eq!(revocations(&conn, &issue_id, REVOKE_ONE_SHOT_MIGRATION), 1);
    assert!(!passes(&conn, Tier::Commit));
    let audits = audit_rows(&conn);
    drop(conn);
    let conn = crate::issues::service::open(dir.path()).unwrap();
    assert_eq!(audit_rows(&conn), audits, "第二次打开不重复追加");
}

/// 原外部授权不是 local_edit（read_only）时按原档位补签；多次旧批准全部撤回、只补签一次。
#[test]
fn regrant_keeps_original_tier_and_handles_repeated_approvals() {
    let (_dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::ReadOnly, "1");
    legacy_approval(&conn, &issue_id, Tier::Commit);
    legacy_approval(&conn, &issue_id, Tier::PushPr);
    run(&mut conn, &Policy::current(), NOW).unwrap();
    assert_eq!(revocations(&conn, &issue_id, REVOKE_ONE_SHOT_MIGRATION), 2);
    let latest = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert_eq!(latest.max_tier, Tier::ReadOnly);
    assert!(!latest.revoked);
}

/// 当前策略不允许按原档位补签时只撤不补：任务没有有效授权，越档照常被拦。
#[test]
fn policy_cap_blocks_regrant_but_still_revokes() {
    let (_dir, mut conn) = db();
    let issue_id = handoff_with(&mut conn, Tier::LocalEdit, "1");
    legacy_approval(&conn, &issue_id, Tier::Commit);
    let mut strict = Policy::current();
    strict.source_caps = vec![(ActorKind::SelfUser, Tier::ExternalMessage)];
    let tx = conn.transaction().unwrap();
    migrate(&tx, &strict, NOW).unwrap();
    tx.commit().unwrap();
    let latest = mandate::latest(&conn, &issue_id).unwrap().unwrap();
    assert!(latest.revoked, "只撤不补");
    assert!(!passes(&conn, Tier::LocalEdit));
}

/// 本人任务的补签授权不动。
#[test]
fn self_issue_approval_is_untouched() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    legacy_approval(&conn, &issue.id, Tier::PushPr);
    assert!(run(&mut conn, &Policy::current(), NOW).unwrap().is_empty());
    assert_eq!(revocations(&conn, &issue.id, REVOKE_ONE_SHOT_MIGRATION), 0);
    assert!(passes(&conn, Tier::PushPr));
}
