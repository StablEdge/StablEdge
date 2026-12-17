//! 回写来源（Q175-D4）的发送：GitHub 用代码托管账号发评论并带标记、同一条回写重放只有一条评论、
//! 平台拒绝直接失败而瞬时错误重试、个人版下团队来源延后、飞书经渠道按回写去重键发。

use super::fixtures::NOW;
use super::intake_channel_hook_tests::{feishu_settings, signal, APP, MEMBER, TASK_GROUP};
use super::intake_channel_reply_tests::FakeReplier;
use super::intake_fixtures::save;
use super::writeback_fixtures::effect_row as row;
use super::writeback_fixtures::*;
use crate::forge::tests_mock::{json as reply, MockServer};
use crate::issues::codes::{ISSUE_WRITEBACK_DEFERRED, ISSUE_WRITEBACK_FAILED};
use crate::issues::constants::history_kind as hk;
use crate::issues::intake::channel_hook::ingest;
use crate::issues::intake::constants::SIDE_EFFECT_CLAIM_LEASE_MS;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::dedupe_key::{dedupe_key, EffectKind};
use crate::issues::intake::reply_queue::{self, Settlement};
use crate::issues::intake::store as intake_store;
use crate::issues::intake::types::{IntakeAcceptInput, IntakeSource, SideEffectState};
use crate::issues::intake::writeback;
use crate::issues::intake::writeback_send::{settlement_for_forge, settlement_for_status};
use crate::issues::lifecycle;
use crate::issues::mandate::Policy;
use crate::issues::model::Outcome;
use crate::issues::store as issue_store;
use crate::issues::sync_shared::marker::comment_marker;
use serde_json::json;

const COMMENTS: &str = "/repos/acme/app/issues/7/comments";

#[tokio::test]
async fn confirmed_github_writeback_posts_one_marked_comment_and_records_history() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", COMMENTS, vec![reply(200, json!([]))]).on(
        "POST",
        COMMENTS,
        vec![reply(201, json!({ "id": 1 }))],
    );
    let forge = forge_store(dir.path(), &server.base);
    let (issue_id, effect) = confirmed_github(dir.path());
    let report = run_tick(dir.path(), true, None, Some(&forge), NOW + 1).await;
    assert_eq!(report.issues, vec![issue_id.clone()]);
    let posts = server.hits_to("POST", COMMENTS);
    assert_eq!(posts.len(), 1);
    let body = posts[0].body["body"].as_str().unwrap().to_owned();
    assert!(body.starts_with(EDITED));
    assert!(body.ends_with(&comment_marker(&effect)));
    assert_eq!(
        posts[0].headers.get("authorization").unwrap(),
        &format!("Bearer {FORGE_TOKEN}")
    );
    assert_eq!(row(dir.path(), &effect).state, SideEffectState::Sent);
    let conn = issue_store::open(dir.path()).unwrap();
    assert_eq!(history_count(&conn, &issue_id, hk::WRITEBACK_SENT), 1);
    // 再跑一轮不会再发。
    run_tick(dir.path(), true, None, Some(&forge), NOW + 2).await;
    assert_eq!(server.hits_to("POST", COMMENTS).len(), 1);
}

/// 必测②：同一条回写重放两次（第一次发出后结算丢了、租约过期被重新认领）只有一条评论。
#[tokio::test]
async fn replaying_the_same_writeback_twice_leaves_one_comment() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    let (issue_id, effect) = confirmed_github(dir.path());
    let posted = json!([{ "id": 1, "body": format!("{EDITED}\n\n{}", comment_marker(&effect)) }]);
    server
        .on(
            "GET",
            COMMENTS,
            vec![reply(200, json!([])), reply(200, posted)],
        )
        .on("POST", COMMENTS, vec![reply(201, json!({ "id": 1 }))]);
    let forge = forge_store(dir.path(), &server.base);
    let first = {
        let mut conn = issue_store::open(dir.path()).unwrap();
        reply_queue::claim_due(&mut conn, NOW + 1, 16).unwrap()
    };
    assert_eq!(first.len(), 1);
    // 第一次发出去了，但没来得及结算。
    assert_eq!(
        send_github_now(dir.path(), Some(&forge), &first[0]).await,
        Settlement::Sent
    );
    let later = NOW + 1 + SIDE_EFFECT_CLAIM_LEASE_MS + 1;
    run_tick(dir.path(), true, None, Some(&forge), later).await;
    assert_eq!(server.hits_to("POST", COMMENTS).len(), 1, "重放不再发评论");
    assert_eq!(row(dir.path(), &effect).state, SideEffectState::Sent);
    // 旧认领的结算已失效，不会把状态改回去。
    let mut conn = issue_store::open(dir.path()).unwrap();
    let stale = reply_queue::settle(&mut conn, &first[0].claim_id, Settlement::Sent, later);
    assert_eq!(stale.unwrap(), None);
    assert_eq!(history_count(&conn, &issue_id, hk::WRITEBACK_SENT), 1);
    writeback::record_sent(&conn, &effect, later + 1).unwrap();
    assert_eq!(history_count(&conn, &issue_id, hk::WRITEBACK_SENT), 1);
}

#[tokio::test]
async fn platform_rejections_fail_at_once_without_retry() {
    for status in [401_u16, 403, 404, 422] {
        let dir = tempfile::tempdir().unwrap();
        let server = MockServer::start().await;
        server.on("GET", COMMENTS, vec![reply(200, json!([]))]).on(
            "POST",
            COMMENTS,
            vec![reply(status, json!({}))],
        );
        let forge = forge_store(dir.path(), &server.base);
        let (_, effect) = confirmed_github(dir.path());
        let report = run_tick(dir.path(), true, None, Some(&forge), NOW + 1).await;
        let after = row(dir.path(), &effect);
        assert_eq!(after.state, SideEffectState::Failed, "HTTP {status}");
        assert_eq!(after.attempts, 1);
        assert!(after
            .last_error
            .unwrap()
            .starts_with(ISSUE_WRITEBACK_FAILED));
        assert!(!report.errors.is_empty(), "失败进本轮报告");
    }
}

#[tokio::test]
async fn transient_errors_stay_pending_for_retry() {
    for status in [500_u16, 502] {
        let dir = tempfile::tempdir().unwrap();
        let server = MockServer::start().await;
        server.on("GET", COMMENTS, vec![reply(200, json!([]))]).on(
            "POST",
            COMMENTS,
            vec![reply(status, json!({}))],
        );
        let forge = forge_store(dir.path(), &server.base);
        let (_, effect) = confirmed_github(dir.path());
        run_tick(dir.path(), true, None, Some(&forge), NOW + 1).await;
        let after = row(dir.path(), &effect);
        assert_eq!(
            (after.state, after.attempts),
            (SideEffectState::Pending, 1),
            "HTTP {status}"
        );
    }
    // 限流（重试耗尽）也重试。
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", COMMENTS, vec![reply(429, json!({}))]);
    let forge = forge_store(dir.path(), &server.base);
    let (_, effect) = confirmed_github(dir.path());
    run_tick(dir.path(), true, None, Some(&forge), NOW + 1).await;
    assert_eq!(row(dir.path(), &effect).state, SideEffectState::Pending);
    assert!(server.hits_to("POST", COMMENTS).is_empty());
}

#[test]
fn settlement_classification() {
    for status in [401_u16, 403, 404, 422] {
        assert!(matches!(
            settlement_for_status(status),
            Settlement::Fatal(_)
        ));
    }
    for status in [500_u16, 502, 503] {
        assert!(matches!(
            settlement_for_status(status),
            Settlement::Retry(_)
        ));
    }
    let network =
        crate::forge::types::ForgeError::retryable(crate::forge::codes::NETWORK, "offline".into());
    assert!(matches!(
        settlement_for_forge(&network),
        Settlement::Retry(_)
    ));
    let invalid =
        crate::forge::types::ForgeError::new(crate::forge::codes::API_FAILED, "bad".into());
    assert!(matches!(
        settlement_for_forge(&invalid),
        Settlement::Fatal(_)
    ));
}

#[tokio::test]
async fn missing_forge_account_or_bad_target_fails_without_request() {
    let dir = tempfile::tempdir().unwrap();
    let (_, effect) = confirmed_github(dir.path());
    run_tick(dir.path(), true, None, None, NOW + 1).await;
    assert_eq!(row(dir.path(), &effect).state, SideEffectState::Failed);

    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    let forge = forge_store(dir.path(), &server.base);
    let (_, effect) = confirmed_github(dir.path());
    let conn = issue_store::open(dir.path()).unwrap();
    conn.execute(
        "UPDATE issue_side_effect SET target = 'not-a-target' WHERE id = ?1",
        [&effect],
    )
    .unwrap();
    drop(conn);
    run_tick(dir.path(), true, None, Some(&forge), NOW + 1).await;
    assert_eq!(row(dir.path(), &effect).state, SideEffectState::Failed);
    assert!(server.hits().is_empty());
}

#[tokio::test]
async fn team_only_source_is_deferred_on_personal_edition_without_counting() {
    let dir = tempfile::tempdir().unwrap();
    let effect = pending_of(dir.path(), IntakeSource::FeishuProject);
    let report = run_tick(dir.path(), false, None, None, NOW + 1).await;
    let after = row(dir.path(), &effect);
    assert_eq!((after.state, after.attempts), (SideEffectState::Pending, 0));
    assert!(after
        .last_error
        .unwrap()
        .starts_with(ISSUE_WRITEBACK_DEFERRED));
    assert!(report.issues.is_empty(), "延后不广播");
}

#[tokio::test]
async fn second_batch_sources_fail_as_unsupported() {
    for source in [IntakeSource::Team, IntakeSource::Colleague] {
        let dir = tempfile::tempdir().unwrap();
        let effect = pending_of(dir.path(), source);
        run_tick(dir.path(), true, None, None, NOW + 1).await;
        assert_eq!(
            row(dir.path(), &effect).state,
            SideEffectState::Failed,
            "{source:?}"
        );
    }
}

#[tokio::test]
async fn agent_writeback_to_a_gone_thread_fails_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let effect = pending_of(dir.path(), IntakeSource::Agent);
    run_tick(dir.path(), true, None, None, NOW + 1).await;
    let after = row(dir.path(), &effect);
    assert_eq!((after.state, after.attempts), (SideEffectState::Failed, 1));
}

#[tokio::test]
async fn feishu_writeback_goes_through_channel_with_its_own_dedupe_key() {
    let dir = tempfile::tempdir().unwrap();
    let (intake_id, effect) = {
        let mut conn = issue_store::open(dir.path()).unwrap();
        save(&conn, &feishu_settings());
        let message = signal(TASK_GROUP, MEMBER, "帮忙看下构建失败");
        ingest(&mut conn, true, &Policy::current(), NOW, &message).unwrap();
        let intake_id = intake_store::list(&conn, true).unwrap()[0].id.clone();
        let issue_id = decide::accept(
            &mut conn,
            &intake_id,
            &IntakeAcceptInput::default(),
            Decider::SelfUser,
            &Policy::current(),
            NOW,
        )
        .unwrap();
        lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
        let draft = writeback_of(&conn, &issue_id).unwrap();
        writeback::confirm(&conn, &draft.id, EDITED, NOW).unwrap();
        (intake_id, draft.id)
    };
    let channel = FakeReplier::answering(Ok(()));
    run_tick(dir.path(), true, Some(&channel), None, NOW + 1).await;
    let key = dedupe_key(&intake_id, EffectKind::CompletionWriteback);
    let sent = channel.sent.lock().unwrap().clone();
    let ours: Vec<_> = sent.iter().filter(|s| s.3 == key).collect();
    assert_eq!(ours.len(), 1);
    assert_eq!(ours[0].0, APP);
    assert_eq!(ours[0].1, TASK_GROUP);
    assert_ne!(key, dedupe_key(&intake_id, EffectKind::RejectNotice));
    assert_eq!(row(dir.path(), &effect).state, SideEffectState::Sent);
}
