//! Q175：任务记录上读时推导的 `sourceLink` / `intakeId`（不落新列、不加迁移）。

use super::fixtures::{create, create_with, db, NOW};
use super::intake_agent_fixtures::{accept as agent_accept, created, suggest_peer, todo, user_db};
use super::intake_fixtures::*;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::types::{IntakeAcceptInput, IntakeMode, IntakeStrength};
use crate::issues::mandate::Policy;
use crate::issues::model::{IssueLink, LinkKind};
use crate::issues::rows;

const GITHUB_LINK: &str = "https://github.com/acme/app/issues/7#issuecomment-1";

#[test]
fn manual_issue_has_neither_link_nor_intake() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    assert_eq!(issue.source_link, None);
    assert_eq!(issue.intake_id, None);
    let listed = rows::list(&conn, false, NOW).unwrap();
    assert_eq!(listed[0].source_link, None);
    assert_eq!(listed[0].intake_id, None);
}

#[test]
fn accepted_external_intake_carries_its_id_and_origin_link() {
    let (_dir, mut conn) = db();
    save(&conn, &settings_with(IntakeMode::Observe));
    let intake_id = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));
    let issue_id = decide::accept(
        &mut conn,
        &intake_id,
        &IntakeAcceptInput::default(),
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap();
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.intake_id.as_deref(), Some(intake_id.as_str()));
    assert_eq!(record.source_link.as_deref(), Some(GITHUB_LINK));
    let listed = rows::list(&conn, true, NOW).unwrap();
    let same = listed.iter().find(|r| r.id == issue_id).unwrap();
    assert_eq!(same.intake_id.as_deref(), Some(intake_id.as_str()));
    assert_eq!(same.source_link.as_deref(), Some(GITHUB_LINK));
}

#[test]
fn agent_intake_has_intake_id_but_no_source_link() {
    let (_d, mut conn) = db();
    let (_u, users) = user_db();
    let intake_id = created(&mut conn, &users, todo(suggest_peer));
    let issue_id = agent_accept(&mut conn, &intake_id, &IntakeAcceptInput::default(), None);
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.intake_id.as_deref(), Some(intake_id.as_str()));
    // Agent 来源的 link 是来源对话 id，不是来源原处的链接。
    assert_eq!(record.source_link, None);
}

#[test]
fn external_link_on_issue_is_the_fallback_source_link() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |input| {
        input.links = vec![IssueLink {
            kind: LinkKind::External,
            value: GITHUB_LINK.into(),
            deleted: false,
        }];
    });
    assert_eq!(issue.intake_id, None);
    assert_eq!(issue.source_link.as_deref(), Some(GITHUB_LINK));
}

#[test]
fn literal_values_in_the_select_match_the_enums() {
    // `rows::ISSUE_SELECT` 里按字面写了这两个存储值，枚举改名时这里会提醒同步。
    use crate::issues::intake::types::IntakeSource;
    assert_eq!(IntakeSource::Agent.as_str(), "agent");
    assert_eq!(LinkKind::External.as_str(), "external");
}
