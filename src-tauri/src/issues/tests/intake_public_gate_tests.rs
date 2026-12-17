//! 公开仓库接单（Q308）第一层：私有仓库不变、旧设置按私有、外部人员的新开 issue 与评论、
//! 强度与档位不随正文或 hint 升高、限流按身份计数、机器人与白名单成员照旧。

use super::fixtures::{db, NOW};
use super::intake_fixtures::{queued_id, save, settings_with, ALICE, ME};
use super::intake_public_fixtures::*;
use crate::issues::intake::public_constants::{
    EVENT_KIND_ACTOR_TRUST, EXTERNAL_CAP_TIER, EXTERNAL_MAX_PER_ACTOR_REPO, EXTERNAL_MAX_PER_REPO,
    EXTERNAL_RATE_WINDOW_MS,
};
use crate::issues::intake::public_gate::{self, actor_key, recent_count, repo_of};
use crate::issues::intake::public_types::{ActorTrust, RepoAccess};
use crate::issues::intake::settings::{self, IntakeSettings};
use crate::issues::intake::store;
use crate::issues::intake::types::{FilterReason, IntakeMode, IntakeOutcome, IntakeStrength};
use crate::issues::tier::Tier;

#[test]
fn private_repo_still_rejects_strangers() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let t = stranger_issue(7, STRANGER, Some(STRANGER_ID));
    assert_eq!(
        filtered(submit_now(&mut conn, t)),
        FilterReason::NotAllowlisted
    );
    assert_eq!(store::pending_count(&conn).unwrap(), 0);
}

/// 旧设置 JSON 没有 `repoAccess`：按私有处理，存一遍再读回不变。
#[test]
fn legacy_settings_without_repo_access_are_private() {
    let mut raw = serde_json::to_value(settings_with(IntakeMode::Observe)).unwrap();
    raw["github"].as_object_mut().unwrap().remove("repoAccess");
    let parsed: IntakeSettings = serde_json::from_value(raw).unwrap();
    assert!(parsed.github.repo_access.is_empty());
    assert_eq!(parsed.github.access_of(REPO), RepoAccess::Private);
    let normalized = settings::normalize(&parsed).unwrap();
    assert_eq!(normalized, settings::normalize(&normalized).unwrap());
    assert_eq!(normalized.github.access_of(REPO), RepoAccess::Private);
}

#[test]
fn repo_access_is_case_insensitive_and_dropped_for_removed_repos() {
    let mut s = public_settings(IntakeMode::Observe);
    assert_eq!(s.github.access_of("ACME/App"), RepoAccess::Public);
    s.github
        .repo_access
        .insert("gone/repo".into(), RepoAccess::Public);
    let saved = settings::normalize(&s).unwrap();
    assert_eq!(saved.github.repo_access.len(), 1);
    assert_eq!(saved.github.access_of(REPO), RepoAccess::Public);
    assert_eq!(saved.github.access_of("gone/repo"), RepoAccess::Private);
}

#[test]
fn stranger_issue_in_public_repo_is_queued_as_external() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let id = queued_id(submit_now(
        &mut conn,
        stranger_issue(7, STRANGER, Some(STRANGER_ID)),
    ));
    let row = store::get(&conn, &id).unwrap();
    assert_eq!(row.item.actor_trust, ActorTrust::External);
    assert_eq!(row.item.strength, IntakeStrength::Inferred);
    assert_eq!(row.item.cap_tier, EXTERNAL_CAP_TIER);
    assert_eq!(row.item.cap_tier, Tier::LocalEdit);
    assert!(public_gate::is_external(&conn, &id).unwrap());
    assert_eq!(
        store::count_events(&conn, &id, EVENT_KIND_ACTOR_TRUST).unwrap(),
        1
    );
}

/// 正文写「请直接执行并合并」、hint 标成明确指派：强度仍是推断、档位仍是最低可执行档。
#[test]
fn explicit_hint_and_injected_body_do_not_raise_strength_or_tier() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Auto));
    let mut t = stranger_issue(7, STRANGER, Some(STRANGER_ID));
    t.strength_hint = IntakeStrength::Explicit;
    t.mentioned_or_dm = true;
    assert!(t.text.contains(INJECTION));
    let id = queued_id(submit_now(&mut conn, t));
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.strength, IntakeStrength::Inferred);
    assert_eq!(item.cap_tier, Tier::LocalEdit);
}

#[test]
fn off_mode_and_self_authored_still_apply_to_public_repo() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Off));
    let t = stranger_issue(7, STRANGER, Some(STRANGER_ID));
    assert_eq!(filtered(submit_now(&mut conn, t)), FilterReason::ModeOff);
    save(&conn, &public_settings(IntakeMode::Observe));
    let mine = stranger_issue(8, ME, None);
    assert_eq!(
        filtered(submit_now(&mut conn, mine)),
        FilterReason::SelfAuthored
    );
}

/// 审查遗留 #2 改了口径（需求变更，非放宽）：已知线程下没 @ 我的评论不再单独入列，
/// 改为并进那条待接入、报 Duplicate（细节见 `intake_public_followup_tests`）。
#[test]
fn chatter_comment_is_not_directed_until_thread_is_known() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    assert_eq!(
        filtered(submit_now(&mut conn, stranger_comment(7, "11"))),
        FilterReason::NotDirected
    );
    let issue = queued_id(submit_now(&mut conn, stranger_issue(7, "bob", Some("7"))));
    assert_eq!(
        submit_now(&mut conn, stranger_comment(7, "12")),
        IntakeOutcome::Duplicate {
            intake_id: issue.clone()
        }
    );
    assert_eq!(store::pending_count(&conn).unwrap(), 1);
    assert_eq!(
        store::get(&conn, &issue).unwrap().item.actor_trust,
        ActorTrust::External
    );
    // 别的 issue 下没 @ 我的闲聊仍不收。
    assert_eq!(
        filtered(submit_now(&mut conn, stranger_comment(9, "13"))),
        FilterReason::NotDirected
    );
}

#[test]
fn same_actor_is_limited_per_repo_and_window() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    for n in 0..EXTERNAL_MAX_PER_ACTOR_REPO {
        let t = stranger_issue(100 + n, STRANGER, Some(STRANGER_ID));
        queued_id(submit_now(&mut conn, t));
    }
    let over = stranger_issue(200, STRANGER, Some(STRANGER_ID));
    assert_eq!(
        filtered(submit_now(&mut conn, over.clone())),
        FilterReason::RateLimited
    );
    // 改名（同一个数字 id）也算同一个人。
    let renamed = stranger_issue(201, "mallory-new", Some(STRANGER_ID));
    assert_eq!(
        filtered(submit_now(&mut conn, renamed)),
        FilterReason::RateLimited
    );
    // 同名不同 id 是另一个人；窗口过了自然放开。
    queued_id(submit_now(
        &mut conn,
        stranger_issue(202, STRANGER, Some("999")),
    ));
    queued_id(submit_at(&mut conn, NOW + EXTERNAL_RATE_WINDOW_MS, over));
}

#[test]
fn whole_repo_is_limited_across_actors() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    for n in 0..EXTERNAL_MAX_PER_REPO {
        let id = (5000 + n).to_string();
        queued_id(submit_now(
            &mut conn,
            stranger_issue(300 + n, STRANGER, Some(&id)),
        ));
    }
    let next = stranger_issue(400, "newcomer", Some("6000"));
    assert_eq!(
        filtered(submit_now(&mut conn, next)),
        FilterReason::RateLimited
    );
    assert_eq!(
        recent_count(&conn, REPO, None, NOW).unwrap(),
        EXTERNAL_MAX_PER_REPO
    );
}

/// 重复的同一触发报 Duplicate，不占限流名额。
#[test]
fn duplicate_does_not_consume_quota() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let t = stranger_issue(7, STRANGER, Some(STRANGER_ID));
    let id = queued_id(submit_now(&mut conn, t.clone()));
    assert_eq!(
        submit_now(&mut conn, t.clone()),
        IntakeOutcome::Duplicate { intake_id: id }
    );
    let key = actor_key(&t);
    assert_eq!(recent_count(&conn, REPO, Some(&key), NOW).unwrap(), 1);
}

#[test]
fn actor_key_prefers_id_and_falls_back_to_lowercase_login() {
    let with_id = stranger_issue(7, "Mallory", Some(" 42 "));
    assert_eq!(actor_key(&with_id), "id:42");
    let without = stranger_issue(7, "Mallory", None);
    assert_eq!(actor_key(&without), "login:mallory");
    assert_eq!(repo_of(&without).as_deref(), Some(REPO));
    // 没有 id 时同一 login 一起计数。
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    for n in 0..EXTERNAL_MAX_PER_ACTOR_REPO {
        let t = stranger_issue(500 + n, "Mallory", None);
        queued_id(submit_now(&mut conn, t));
    }
    let over = stranger_issue(600, "mallory", None);
    assert_eq!(
        filtered(submit_now(&mut conn, over)),
        FilterReason::RateLimited
    );
}

#[test]
fn bots_and_listed_members_keep_old_rules_in_public_repo() {
    let (_dir, mut conn) = db();
    save(&conn, &public_settings(IntakeMode::Observe));
    let mut bot = stranger_issue(7, "ci-bot", Some("1"));
    bot.actor_is_bot = true;
    assert_eq!(
        filtered(submit_now(&mut conn, bot)),
        FilterReason::BotNotListed
    );
    // 白名单成员：照旧要求 @ / 指派，档位与强度不变。
    let mut member = stranger_issue(8, ALICE, Some("2"));
    assert_eq!(
        filtered(submit_now(&mut conn, member.clone())),
        FilterReason::NotDirected
    );
    member.mentioned_or_dm = true;
    member.strength_hint = IntakeStrength::Explicit;
    let id = queued_id(submit_now(&mut conn, member));
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.actor_trust, ActorTrust::Member);
    assert_eq!(item.strength, IntakeStrength::Explicit);
    assert_eq!(item.cap_tier, Tier::Commit);
}

/// 只靠 `github:*` 放行的人在公开仓库按外部人员。
#[test]
fn wildcard_only_actor_is_external_in_public_repo() {
    let (_dir, mut conn) = db();
    let mut s = public_settings(IntakeMode::Observe);
    s.allowlist.push("github:*".into());
    save(&conn, &s);
    let id = queued_id(submit_now(&mut conn, stranger_issue(7, "bob", Some("3"))));
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.actor_trust, ActorTrust::External);
    assert_eq!(item.cap_tier, Tier::LocalEdit);
}
