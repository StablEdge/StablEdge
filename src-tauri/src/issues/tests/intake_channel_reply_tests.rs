//! 飞书来源的拒绝通知改走远端控制渠道：挂在原消息下、去重键跨设备稳定；发送通道不可用时
//! 保持 pending 不计失败；230002 给具名错误；实时与补拉先后到达同一条消息只入列一次，
//! 轮询不再对飞书发任何 HTTP 请求。

use super::fixtures::NOW;
use super::intake_channel_hook_tests::{feishu_settings, signal, APP, MEMBER, TASK_GROUP};
use super::intake_fixtures::*;
use crate::channel::intake_reply::{IntakeReply, ReplyFailure};
use crate::forge::tests_mock::MockServer;
use crate::issues::codes::{ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT, ISSUE_INTAKE_FEISHU_NOT_MIGRATED};
use crate::issues::intake::channel_hook::ingest;
use crate::issues::intake::channel_reply::{chat_of_link, ChannelReplier};
use crate::issues::intake::constants::SIDE_EFFECT_MAX_ATTEMPTS;
use crate::issues::intake::dedupe_key::{dedupe_key, EffectKind};
use crate::issues::intake::poller::{tick, PollEnv, TickReport};
use crate::issues::intake::reply_queue::{self, receipt};
use crate::issues::intake::settings::IntakeSettings;
use crate::issues::intake::sources::Endpoints;
use crate::issues::intake::types::SideEffectState;
use crate::issues::intake::{decide, store};
use crate::issues::mandate::Policy;
use crate::issues::store as issue_store;
use futures_util::future::BoxFuture;
use std::path::Path;
use std::sync::Mutex;

/// 假渠道：记下每次发出的回复，按预设结果作答。
pub(super) struct FakeReplier {
    answer: Result<(), ReplyFailure>,
    pub(super) sent: Mutex<Vec<(String, String, String, String)>>,
}

impl FakeReplier {
    pub(super) fn answering(answer: Result<(), ReplyFailure>) -> Self {
        Self {
            answer,
            sent: Mutex::new(Vec::new()),
        }
    }
}

impl ChannelReplier for FakeReplier {
    fn reply<'a>(&'a self, reply: IntakeReply<'a>) -> BoxFuture<'a, Result<(), ReplyFailure>> {
        self.sent.lock().unwrap().push((
            reply.account_id.to_owned(),
            reply.peer_id.to_owned(),
            reply.message_id.to_owned(),
            reply.dedupe_key.to_owned(),
        ));
        let answer = self.answer.clone();
        Box::pin(async move { answer })
    }
}

/// 经钩子入列一条任务群消息再拒绝，返回（待接入 id，副作用 id）。
fn rejected(root: &Path, s: &IntakeSettings) -> (String, String) {
    let mut conn = issue_store::open(root).unwrap();
    save(&conn, &feishu_settings());
    let message = signal(TASK_GROUP, MEMBER, "帮忙看下构建失败");
    ingest(&mut conn, true, &Policy::current(), NOW, &message).unwrap();
    let id = store::list(&conn, true).unwrap()[0].id.clone();
    let effect = decide::reject(&mut conn, &id, "本周排满", NOW)
        .unwrap()
        .unwrap();
    save(&conn, s);
    (id, effect)
}

async fn run(root: &Path, channel: Option<&dyn ChannelReplier>, now: i64) -> TickReport {
    let secrets = memory_secrets();
    let policy = Policy::current();
    let endpoints = Endpoints::default();
    let env = PollEnv {
        user_root: root,
        team_edition: true,
        secrets: &secrets,
        endpoints: &endpoints,
        judge: None,
        policy: &policy,
        channel,
        forge: None,
    };
    tick(&env, now).await
}

fn outcomes(root: &Path, effect: &str) -> Vec<(String, String)> {
    let conn = issue_store::open(root).unwrap();
    reply_queue::receipts(&conn, effect)
        .unwrap()
        .into_iter()
        .map(|r| (r.outcome, r.detail))
        .collect()
}

fn reply_state(root: &Path, id: &str) -> (Option<SideEffectState>, i64) {
    let conn = issue_store::open(root).unwrap();
    let item = store::get(&conn, id).unwrap().item;
    (item.reply_state, item.reply_attempts)
}

#[tokio::test]
async fn a_rejection_is_sent_under_the_original_message_with_the_reject_notice_key() {
    let dir = tempfile::tempdir().unwrap();
    let (id, effect) = rejected(dir.path(), &feishu_settings());
    let channel = FakeReplier::answering(Ok(()));
    let report = run(dir.path(), Some(&channel), NOW + 1).await;
    assert_eq!(report.replied, vec![id.clone()]);
    let sent = channel.sent.lock().unwrap().clone();
    assert_eq!(
        sent,
        vec![(
            APP.to_owned(),
            TASK_GROUP.to_owned(),
            "om_1".to_owned(),
            dedupe_key(&id, EffectKind::RejectNotice),
        )]
    );
    assert_ne!(sent[0].3, dedupe_key(&id, EffectKind::Receipt));
    assert_eq!(reply_state(dir.path(), &id).0, Some(SideEffectState::Sent));
    let kinds: Vec<String> = outcomes(dir.path(), &effect)
        .into_iter()
        .map(|(o, _)| o)
        .collect();
    assert_eq!(kinds, [receipt::QUEUED, receipt::SENT]);
}

#[tokio::test]
async fn a_feishu_reply_without_a_selected_account_stays_pending_without_counting_failures() {
    let dir = tempfile::tempdir().unwrap();
    let mut unselected = feishu_settings();
    unselected.feishu.account_id = String::new();
    let (id, effect) = rejected(dir.path(), &unselected);
    let channel = FakeReplier::answering(Ok(()));
    let mut at = NOW + 1;
    for _ in 0..=SIDE_EFFECT_MAX_ATTEMPTS {
        let report = run(dir.path(), Some(&channel), at).await;
        assert!(report.replied.is_empty(), "延后不算结算");
        at += 10 * 60 * 1_000;
    }
    assert!(channel.sent.lock().unwrap().is_empty());
    assert_eq!(
        reply_state(dir.path(), &id),
        (Some(SideEffectState::Pending), 0)
    );
    let log = outcomes(dir.path(), &effect);
    assert_eq!(log.len(), 2, "原因不变只记一条延后回执：{log:?}");
    assert_eq!(log[1].0, receipt::DEFERRED);
    assert!(log[1].1.contains(ISSUE_INTAKE_FEISHU_NOT_MIGRATED));

    // 选好远端控制里的飞书账号后下一轮就发出去，延后的行不会被判成永久失败。
    save(&issue_store::open(dir.path()).unwrap(), &feishu_settings());
    run(dir.path(), Some(&channel), at).await;
    assert_eq!(reply_state(dir.path(), &id).0, Some(SideEffectState::Sent));
}

#[tokio::test]
async fn an_unavailable_channel_defers_instead_of_failing() {
    for failure in [
        ReplyFailure::AccountUnavailable,
        ReplyFailure::NotConnected,
        ReplyFailure::PeerNotAllowed,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let (id, _) = rejected(dir.path(), &feishu_settings());
        let channel = FakeReplier::answering(Err(failure.clone()));
        let mut at = NOW + 1;
        for _ in 0..=SIDE_EFFECT_MAX_ATTEMPTS {
            run(dir.path(), Some(&channel), at).await;
            at += 10 * 60 * 1_000;
        }
        assert_eq!(
            reply_state(dir.path(), &id),
            (Some(SideEffectState::Pending), 0),
            "{failure:?}"
        );
    }
    let dir = tempfile::tempdir().unwrap();
    let (id, _) = rejected(dir.path(), &feishu_settings());
    run(dir.path(), None, NOW + 1).await;
    assert_eq!(
        reply_state(dir.path(), &id),
        (Some(SideEffectState::Pending), 0),
        "渠道还没装上"
    );
}

#[tokio::test]
async fn a_bot_missing_from_the_chat_fails_with_a_named_error() {
    let dir = tempfile::tempdir().unwrap();
    let (id, effect) = rejected(dir.path(), &feishu_settings());
    let channel = FakeReplier::answering(Err(ReplyFailure::BotNotInChat));
    let report = run(dir.path(), Some(&channel), NOW + 1).await;
    assert_eq!(report.replied, vec![id.clone()]);
    assert!(
        report
            .errors
            .iter()
            .any(|e| e.contains(ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT)),
        "{:?}",
        report.errors
    );
    assert_eq!(
        reply_state(dir.path(), &id).0,
        Some(SideEffectState::Failed)
    );
    let last = outcomes(dir.path(), &effect).pop().unwrap();
    assert_eq!(last.0, receipt::FAILED);
    assert!(last.1.contains(ISSUE_INTAKE_FEISHU_BOT_NOT_IN_CHAT));
}

#[tokio::test]
async fn throttling_and_other_provider_errors_back_off_and_count() {
    let dir = tempfile::tempdir().unwrap();
    let (id, _) = rejected(dir.path(), &feishu_settings());
    let channel = FakeReplier::answering(Err(ReplyFailure::Other {
        code: "CHANNEL_SEND_REJECTED",
        provider_code: Some("CHANNEL_PROVIDER_LARK_ERROR_230020".into()),
    }));
    run(dir.path(), Some(&channel), NOW + 1).await;
    assert_eq!(
        reply_state(dir.path(), &id),
        (Some(SideEffectState::Pending), 1)
    );
}

#[tokio::test]
async fn a_message_arriving_live_then_backfilled_queues_once_without_any_feishu_http_polling() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = feishu_settings();
    s.feishu.self_open_id = "ou_me".into();
    save(&issue_store::open(dir.path()).unwrap(), &s);
    // 轮询唯一的出站基址指向本地 mock：任何 HTTP 请求都会记进 hits。钥匙串里留着一份
    // 41-3 自建链路写过的飞书应用条目，也不该有任何代码去读它。
    let server = MockServer::start().await;
    let secrets = memory_secrets();
    // 钥匙串条目只有团队版的接单凭据保险箱能写（Me 档没有）。
    #[cfg(not(feature = "me"))]
    {
        let leftover = format!("issue-intake|{USER_HASH}|feishu");
        let app = r#"{"app_id":"cli_app","app_secret":"secret"}"#;
        secrets.secrets.write(&leftover, app).unwrap();
    }
    let endpoints = Endpoints {
        github: server.base.clone(),
        allow_insecure_http: true,
    };
    let policy = Policy::current();
    let env = PollEnv {
        user_root: dir.path(),
        team_edition: true,
        secrets: &secrets,
        endpoints: &endpoints,
        judge: None,
        policy: &policy,
        channel: None,
        forge: None,
    };
    let report = tick(&env, NOW).await;
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert!(report.queued.is_empty(), "轮询不再拉飞书");

    // 同一条消息：先经钩子实时到达，再经补拉来一次（实时又重投一次），只入列一次。
    let mut conn = issue_store::open(dir.path()).unwrap();
    let live = signal(TASK_GROUP, MEMBER, "帮忙看下");
    let backfilled = crate::channel::intake_hook::InboundSignal {
        is_backfill: true,
        ..live.clone()
    };
    for message in [&live, &backfilled, &live] {
        ingest(&mut conn, true, &policy, NOW, message).unwrap();
    }
    tick(&env, NOW + 60_000).await;
    assert_eq!(store::list(&conn, false).unwrap().len(), 1);
    assert!(
        server.hits().is_empty(),
        "轮询没有发出任何 HTTP 请求：{:?}",
        server.hits()
    );
}

#[test]
fn the_chat_is_read_back_from_the_link() {
    assert_eq!(chat_of_link("feishu:oc_team/om_1"), Some("oc_team"));
    assert_eq!(chat_of_link("feishu:/om_1"), None);
    assert_eq!(chat_of_link("feishu:oc_team"), None);
    assert_eq!(chat_of_link("https://github.com/acme/app/issues/7"), None);
}
