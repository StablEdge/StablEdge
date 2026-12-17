//! 轮询一轮（本地模拟 GitHub）：启动补拉、游标回退不重复、研判、拒绝后回复来源。

use super::fixtures::NOW;
use super::intake_fixtures::*;
use super::writeback_fixtures::{forge_store, FORGE_TOKEN};
use crate::forge::tests_mock::{json as reply, MockServer};
use crate::issues::intake::constants::CURSOR_REWIND_MS;
use crate::issues::intake::decide;
use crate::issues::intake::poller::{tick, PollEnv};
use crate::issues::intake::reply_queue;
use crate::issues::intake::sources::Endpoints;
use crate::issues::intake::store;
use crate::issues::intake::types::{IntakeMode, IntakeStrength, SideEffectState};
use crate::issues::mandate::Policy;
use crate::issues::store as issue_store;
use serde_json::json;

const ISSUES_PATH: &str = "/repos/acme/app/issues";
const COMMENTS_PATH: &str = "/repos/acme/app/issues/comments";
const REPLY_PATH: &str = "/repos/acme/app/issues/7/comments";
/// 与 `NOW`（1e9 毫秒）同一时刻。
const CREATED: &str = "1970-01-12T13:46:40Z";

fn issue_json() -> serde_json::Value {
    json!({
        "number": 7,
        "title": "登录页报错",
        "body": BODY,
        "html_url": "https://github.com/acme/app/issues/7",
        "created_at": CREATED,
        "updated_at": CREATED,
        "user": {"login": ALICE, "type": "User"},
        "assignees": [{"login": ME}],
    })
}

fn comment_json() -> serde_json::Value {
    json!({
        "id": 99,
        "body": "@me-login 顺便看下注册页",
        "html_url": "https://github.com/acme/app/issues/7#issuecomment-99",
        "issue_url": "https://api.github.com/repos/acme/app/issues/7",
        "created_at": CREATED,
        "updated_at": CREATED,
        "user": {"login": ALICE, "type": "User"},
    })
}

async fn github_server() -> MockServer {
    let server = MockServer::start().await;
    server.on("GET", ISSUES_PATH, vec![reply(200, json!([issue_json()]))]);
    server.on(
        "GET",
        COMMENTS_PATH,
        vec![reply(200, json!([comment_json()]))],
    );
    server
}

fn endpoints(server: &MockServer) -> Endpoints {
    Endpoints {
        github: server.base.clone(),
        allow_insecure_http: true,
    }
}

#[tokio::test]
async fn startup_backfill_then_rewind_does_not_duplicate() {
    let dir = tempfile::tempdir().unwrap();
    save(
        &issue_store::open(dir.path()).unwrap(),
        &settings_with(IntakeMode::Observe),
    );
    let server = github_server().await;
    // GitHub 的凭据是代码托管账号（基址指向 mock）；任务同步保险箱是空的。
    let forge = forge_store(dir.path(), &server.base);
    let secrets = memory_secrets();
    let eps = endpoints(&server);
    let policy = Policy::current();
    let env = PollEnv {
        user_root: dir.path(),
        team_edition: false,
        secrets: &secrets,
        endpoints: &eps,
        judge: None,
        policy: &policy,
        channel: None,
        forge: Some(&forge),
    };
    let first = tick(&env, NOW).await;
    assert!(first.errors.is_empty(), "{:?}", first.errors);
    assert_eq!(first.queued.len(), 2);
    let second = tick(&env, NOW + 60_000).await;
    assert!(second.queued.is_empty());
    assert_eq!(second.duplicates, 2);

    let hits = server.hits_to("GET", ISSUES_PATH);
    assert!(hits[0].headers["authorization"]
        .to_str()
        .unwrap()
        .ends_with(FORGE_TOKEN));
    let rewound = crate::issues::intake::sources::format_time_ms(NOW - CURSOR_REWIND_MS);
    let since = hits[1].query.replace("%3A", ":");
    assert!(since.contains(&rewound), "{since} 应含 {rewound}");

    let conn = issue_store::open(dir.path()).unwrap();
    let items = store::list(&conn, true).unwrap();
    let explicit = items
        .iter()
        .filter(|i| i.strength == IntakeStrength::Explicit)
        .count();
    assert_eq!(explicit, 1, "assignee 是明确指派，评论 @ 是推断");
}

#[tokio::test]
async fn judging_runs_in_tick_and_external_text_is_sent_as_data() {
    let dir = tempfile::tempdir().unwrap();
    let mut settings = settings_with(IntakeMode::Observe);
    settings.judge_model_key = Some(String::from("picked-model"));
    save(&issue_store::open(dir.path()).unwrap(), &settings);
    let server = github_server().await;
    let forge = forge_store(dir.path(), &server.base);
    let secrets = memory_secrets();
    let eps = endpoints(&server);
    let policy = Policy::current();
    let judge = FakeJudge::new(Ok(accept_all()));
    let env = PollEnv {
        user_root: dir.path(),
        team_edition: false,
        secrets: &secrets,
        endpoints: &eps,
        judge: Some(&judge),
        policy: &policy,
        channel: None,
        forge: Some(&forge),
    };
    let report = tick(&env, NOW).await;
    // 同一 issue 线程上两条触发：这一轮只研判一条，另一条下一轮。
    assert_eq!(report.judged, 1);
    assert_eq!(judge.seen.lock().unwrap().len(), 1);
    let sent = judge.seen.lock().unwrap()[0].model_key.clone();
    assert_eq!(
        sent.as_deref(),
        Some("picked-model"),
        "研判请求带上本人选的模型"
    );
    assert_eq!(tick(&env, NOW + 1).await.judged, 1);
}

#[tokio::test]
async fn reject_replies_to_source_with_receipts() {
    let dir = tempfile::tempdir().unwrap();
    save(
        &issue_store::open(dir.path()).unwrap(),
        &settings_with(IntakeMode::Observe),
    );
    let server = github_server().await;
    server.on(
        "POST",
        REPLY_PATH,
        vec![
            reply(500, json!({"message": "boom"})),
            reply(201, json!({"id": 1})),
        ],
    );
    let forge = forge_store(dir.path(), &server.base);
    let secrets = memory_secrets();
    let eps = endpoints(&server);
    let policy = Policy::current();
    let env = PollEnv {
        user_root: dir.path(),
        team_edition: false,
        secrets: &secrets,
        endpoints: &eps,
        judge: None,
        policy: &policy,
        channel: None,
        forge: Some(&forge),
    };
    let id = tick(&env, NOW).await.queued[0].clone();
    let effect = {
        let mut conn = issue_store::open(dir.path()).unwrap();
        decide::reject(&mut conn, &id, "本周排满", NOW)
            .unwrap()
            .unwrap()
    };
    let failed_once = tick(&env, NOW + 1).await;
    assert_eq!(failed_once.replied, vec![id.clone()]);
    let after_backoff = NOW + 1 + reply_queue::backoff_ms(1);
    assert!(tick(&env, after_backoff - 1).await.replied.is_empty());
    assert_eq!(tick(&env, after_backoff).await.replied, vec![id.clone()]);

    let conn = issue_store::open(dir.path()).unwrap();
    let item = store::get(&conn, &id).unwrap().item;
    assert_eq!(item.reply_state, Some(SideEffectState::Sent));
    let posted = server.hits_to("POST", REPLY_PATH);
    assert!(posted[0].body["body"]
        .as_str()
        .unwrap()
        .contains("本周排满"));
    let outcomes: Vec<String> = reply_queue::receipts(&conn, &effect)
        .unwrap()
        .into_iter()
        .map(|r| r.outcome)
        .collect();
    assert_eq!(outcomes, ["queued", "retry_scheduled", "sent"]);
}
