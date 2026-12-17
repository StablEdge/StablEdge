//! 卡片镜像的限流豁免与只读护栏：面板、Agent、卡上作答回写、批量作答都改不了镜像；
//! 另有新类别 `plugin_activation` 与作废原因 `frontend_unsupported` 的接受用例（`mirror_tests.rs` 已接近
//! 300 行评估线，放这里）。

use super::tests::{open, row, run, setup, NOW, TURN};
use super::*;
use crate::storage::db::thread_question::STATUS_VOID;
use crate::thread_question::agent::{self, AskInput, CardAnswer};
use crate::thread_question::constants::{
    CARD_KIND_PLUGIN_ACTIVATION, MIRROR_OUTCOME_APPROVED, QUESTION_GROUP_OPEN_MAX,
    VOID_REASON_FRONTEND_UNSUPPORTED,
};
use crate::thread_question::service;
use crate::thread_question::types::BatchAnswerItem;

#[test]
fn mirrors_skip_question_limits_and_agent_views() {
    let (_dir, conn) = setup();
    let events = (0..=QUESTION_GROUP_OPEN_MAX)
        .map(|i| open("s", &format!("card-{i}")))
        .collect();
    run(&conn, events);
    let input = AskInput {
        title: "要不要发 Win10？".to_owned(),
        body: "正文".to_owned(),
        turn_id: TURN.to_owned(),
        ..AskInput::default()
    };
    // 组内待答上限与每轮提问上限都不算镜像；问题编号也不被镜像撑大。
    let asked = agent::ask(&conn, "s", &input, NOW).unwrap().value;
    assert_eq!(asked.no, 1);
    let (_, items) = agent::list(&conn, "s", Some("all")).unwrap();
    assert_eq!(items.len(), 1);
    // 面板列表与横条计数包含镜像。
    let listed = service::list(&conn, "m", None).unwrap();
    let expected = QUESTION_GROUP_OPEN_MAX + 2;
    assert_eq!(listed.questions.len(), expected);
    assert_eq!(listed.pending_count, i64::try_from(expected).unwrap());
}

/// 插件接入卡（用户 11-22 定入表）：记 `agent_card`，和其他特殊提问卡一样入表、结算。
#[test]
fn plugin_activation_card_is_accepted_as_an_agent_card() {
    let plugin = |event: CardMirrorEvent| CardMirrorEvent {
        card_kind: CARD_KIND_PLUGIN_ACTIVATION.to_owned(),
        source_kind: SOURCE_KIND_AGENT_CARD.to_owned(),
        title: CARD_KIND_PLUGIN_ACTIVATION.to_owned(),
        ..event
    };
    assert!(plugin(open("s", "c")).validate().is_ok());
    let as_confirm = CardMirrorEvent {
        source_kind: SOURCE_KIND_AGENT_CONFIRM.to_owned(),
        ..plugin(open("s", "c"))
    };
    assert!(as_confirm.validate().is_err(), "接入卡只能记 agent_card");
    let (_dir, conn) = setup();
    run(&conn, vec![plugin(open("s", "card-p"))]);
    let pending = row(&conn, "card-p");
    assert_eq!(
        pending.card_kind.as_deref(),
        Some(CARD_KIND_PLUGIN_ACTIVATION)
    );
    assert_eq!(pending.status, STATUS_PENDING);
    let settled = CardMirrorEvent {
        phase: MIRROR_PHASE_SETTLED,
        outcome: Some(MIRROR_OUTCOME_APPROVED.to_owned()),
        ..plugin(open("s", "card-p"))
    };
    run(&conn, vec![settled]);
    let done = row(&conn, "card-p");
    assert_eq!(done.answer_option.as_deref(), Some(MIRROR_OUTCOME_APPROVED));
}

/// 终端前端回了 `frontend_unsupported` 标记：结算记作废，原因照记，不记成拒绝或作答。
#[test]
fn frontend_unsupported_settles_as_a_void_with_its_reason() {
    let unsupported = CardMirrorEvent {
        phase: MIRROR_PHASE_SETTLED,
        void_reason: Some(VOID_REASON_FRONTEND_UNSUPPORTED.to_owned()),
        ..open("s", "card-u")
    };
    assert!(unsupported.validate().is_ok());
    let (_dir, conn) = setup();
    run(&conn, vec![open("s", "card-u")]);
    run(&conn, vec![unsupported]);
    let done = row(&conn, "card-u");
    assert_eq!(done.status, STATUS_VOID);
    assert_eq!(
        done.void_reason.as_deref(),
        Some(VOID_REASON_FRONTEND_UNSUPPORTED)
    );
    assert!(done.answer_option.is_none());
}

#[test]
fn mirrors_are_read_only_for_panel_agent_and_card_writes() {
    let (_dir, conn) = setup();
    run(&conn, vec![open("s", "card-a")]);
    let id = row(&conn, "card-a").id;
    let read_only = codes::QUESTION_READ_ONLY;
    let answered = service::answer(&conn, &id, "好", None, 0, NOW);
    assert_eq!(answered.unwrap_err().code, read_only);
    let voided = service::void(&conn, &id, "不要了", 0, NOW);
    assert_eq!(voided.unwrap_err().code, read_only);
    let resolved = agent::resolve(&conn, "s", &id, "done", NOW);
    assert_eq!(resolved.unwrap_err().code, read_only);
    let answer = CardAnswer {
        via_card_id: "card-a".to_owned(),
        answer_text: "好".to_owned(),
        answer_option: None,
    };
    let settled = agent::card_answered(&conn, "", &answer, NOW).unwrap();
    assert!(settled.value.is_empty());
    let item = BatchAnswerItem {
        id: id.clone(),
        answer_text: "好".to_owned(),
        answer_option: None,
        base_revision: 0,
        handoff: false,
    };
    let batch = service::answer_batch(&conn, &[item], NOW).unwrap();
    let only = &batch.value.result.results[0];
    assert_eq!((only.ok, only.code.as_deref()), (false, Some(read_only)));
    assert!(batch.changed.is_empty() && batch.inbox.is_empty());
    let unchanged = row(&conn, "card-a");
    assert_eq!(
        (unchanged.status.as_str(), unchanged.revision),
        (STATUS_PENDING, 0)
    );
}
