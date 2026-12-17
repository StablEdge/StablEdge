//! 回写来源（Q175-D4）测试的公共构造：从 GitHub 待接入接成任务、查队列、带 forge 账号跑一轮。

use super::fixtures::NOW;
use super::intake_fixtures::{memory_secrets, queued_id, save, settings_with, submit, trigger};
use crate::forge::accounts::account_key;
use crate::forge::client::mask_token;
use crate::forge::constants::GITHUB_PUBLIC_HOST;
use crate::forge::store::{AccountStore, MemorySecretStore};
use crate::forge::types::{ForgeAccountInfo, ForgePlatform};
use crate::issues::intake::channel_reply::ChannelReplier;
use crate::issues::intake::credentials::IntakeSecrets;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::dedupe_key::EffectKind;
use crate::issues::intake::poller::{tick, PollEnv, TickReport};
use crate::issues::intake::reply_queue::{ClaimedEffect, Settlement};
use crate::issues::intake::sources::Endpoints;
use crate::issues::intake::types::{
    ExternalTrigger, IntakeAcceptInput, IntakeMode, IntakeSource, IntakeStrength, SideEffectState,
};
use crate::issues::intake::writeback;
use crate::issues::intake::writeback_queue::{self, EffectRow, NewEffect};
use crate::issues::intake::writeback_send::send_github;
use crate::issues::lifecycle;
use crate::issues::mandate::Policy;
use crate::issues::model::Outcome;
use crate::issues::store as issue_store;
use rusqlite::Connection;
use std::path::Path;
use std::sync::Arc;

pub const TARGET: &str = "acme/app#7";

/// 按给定触发入列并由本人接入，返回 `(待接入 id, 任务 id)`。
pub fn accepted_from(conn: &mut Connection, t: ExternalTrigger) -> (String, String) {
    save(conn, &settings_with(IntakeMode::Observe));
    let intake_id = queued_id(submit(conn, true, t));
    let issue_id = decide::accept(
        conn,
        &intake_id,
        &IntakeAcceptInput::default(),
        Decider::SelfUser,
        &Policy::current(),
        NOW,
    )
    .unwrap();
    (intake_id, issue_id)
}

/// GitHub 来源、回复目标 [`TARGET`] 的已接入任务。
pub fn accepted_github(conn: &mut Connection) -> (String, String) {
    accepted_from(conn, trigger(IntakeStrength::Explicit))
}

pub fn writeback_of(conn: &Connection, issue_id: &str) -> Option<EffectRow> {
    writeback_queue::latest_for_issue(conn, issue_id, EffectKind::CompletionWriteback).unwrap()
}

pub fn count_kind(conn: &Connection, kind: EffectKind) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM issue_side_effect WHERE kind = ?1",
        [kind.as_str()],
        |row| row.get(0),
    )
    .unwrap()
}

/// 关掉 GitHub 拉取（只测发送，不让轮询去拉 issue）。
pub fn stop_pulling(conn: &Connection) {
    let mut s = settings_with(IntakeMode::Observe);
    s.github.enabled = false;
    save(conn, &s);
}

/// 登记了 github.com 账号、基址指向 `base` 的代码托管账号存储。
pub fn forge_store(dir: &Path, base: &str) -> AccountStore {
    let secrets = Arc::new(MemorySecretStore::default());
    let mut store = AccountStore::new(dir, FORGE_USER.into(), secrets);
    store.api_base_override = Some(base.to_owned());
    let account = ForgeAccountInfo {
        key: account_key(ForgePlatform::Github, GITHUB_PUBLIC_HOST, FORGE_LOGIN),
        platform: ForgePlatform::Github,
        host: GITHUB_PUBLIC_HOST.into(),
        login: FORGE_LOGIN.into(),
        scopes: None,
        missing_scopes: Vec::new(),
        allow_insecure_http: true,
        token_mask: mask_token(FORGE_TOKEN),
        added_at: FORGE_ADDED_AT.into(),
        origin: Default::default(),
        reauth_required: false,
        cli_check_issue: None,
    };
    store.save(account, FORGE_TOKEN).unwrap();
    store
}

/// 本人确认发送时改过的回写正文。
pub const EDITED: &str = "登录页已修好，见 PR #9";

/// GitHub 来源的任务完成、本人以 [`EDITED`] 确认发送，返回 `(任务 id, 回写 id)`。
pub fn confirmed_github(root: &Path) -> (String, String) {
    let mut conn = issue_store::open(root).unwrap();
    let (_, issue_id) = accepted_github(&mut conn);
    stop_pulling(&conn);
    lifecycle::close(&mut conn, &issue_id, Outcome::Completed, "", NOW).unwrap();
    let draft = writeback_of(&conn, &issue_id).unwrap();
    writeback::confirm(&conn, &draft.id, EDITED, NOW).unwrap();
    (issue_id, draft.id)
}

/// 直接排一条某来源的待发回写（挂在一条 GitHub 来源的任务上，只测发送路由）。
pub fn pending_of(root: &Path, source: IntakeSource) -> String {
    let mut conn = issue_store::open(root).unwrap();
    let (intake_id, issue_id) = accepted_github(&mut conn);
    stop_pulling(&conn);
    let effect = NewEffect {
        intake_id: &intake_id,
        issue_id: Some(&issue_id),
        kind: EffectKind::CompletionWriteback,
        source,
        target: PENDING_TARGET,
        body: EDITED,
        state: SideEffectState::Pending,
    };
    writeback_queue::enqueue_kind(&conn, &effect, NOW).unwrap()
}

const PENDING_TARGET: &str = "project/item-1";

pub fn effect_row(root: &Path, effect_id: &str) -> EffectRow {
    writeback_queue::get(&issue_store::open(root).unwrap(), effect_id).unwrap()
}

pub const FORGE_USER: &str = "user-hash";
pub const FORGE_LOGIN: &str = "me-login";
pub const FORGE_TOKEN: &str = "ghp_WRITEBACKTOKEN0123456789";
const FORGE_ADDED_AT: &str = "2026-01-01T00:00:00Z";

/// 跑一轮轮询（不研判）。`team` 为假时按个人版跑。任务同步保险箱为空。
pub async fn run_tick(
    root: &Path,
    team: bool,
    channel: Option<&dyn ChannelReplier>,
    forge: Option<&AccountStore>,
    now: i64,
) -> TickReport {
    let secrets = memory_secrets();
    let endpoints = Endpoints::default();
    let env = env_of(root, team, &secrets, &endpoints, channel, forge, &POLICY);
    tick(&env, now).await
}

static POLICY: std::sync::LazyLock<Policy> = std::sync::LazyLock::new(Policy::current);

fn env_of<'a>(
    root: &'a Path,
    team: bool,
    secrets: &'a IntakeSecrets,
    endpoints: &'a Endpoints,
    channel: Option<&'a dyn ChannelReplier>,
    forge: Option<&'a AccountStore>,
    policy: &'a Policy,
) -> PollEnv<'a> {
    PollEnv {
        user_root: root,
        team_edition: team,
        secrets,
        endpoints,
        judge: None,
        policy,
        channel,
        forge,
    }
}

/// 指向 mock 的接单基址。代码托管账号不经它发（走账号自己的基址）；用来验证旧令牌没有被拿去发请求。
pub fn mock_endpoints(base: &str) -> Endpoints {
    Endpoints {
        github: base.to_owned(),
        allow_insecure_http: true,
    }
}

/// 保险箱里留着旧的 GitHub 任务同步令牌（41-4 的 GitHub 条目，值为 [`SYNC_PAT`]）的内存凭据。
/// Q-159 起宿主不读这一条：用它验证「存着也不采用、不删除」。保险箱只有团队版有。
#[cfg(not(feature = "me"))]
pub fn pat_secrets() -> IntakeSecrets {
    let secrets = memory_secrets();
    let raw = serde_json::json!({ "token": SYNC_PAT }).to_string();
    secrets
        .secrets
        .write(&secrets.github_entry(), &raw)
        .unwrap();
    secrets
}

pub const SYNC_PAT: &str = "ghp_SYNCPATTOKEN9876543210";

/// 旧令牌还原样留在保险箱里（宿主不读也不删它）。
#[cfg(not(feature = "me"))]
pub fn legacy_token_kept(secrets: &IntakeSecrets) -> bool {
    let stored = secrets.secrets.read(&secrets.github_entry()).unwrap();
    stored.is_some_and(|raw| raw.contains(SYNC_PAT))
}

/// 代码托管里有 github.com 账号、但它的令牌条目没了（只删测试用内存存储里的条目）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn forge_store_without_token(dir: &Path, base: &str) -> AccountStore {
    let store = forge_store(dir, base);
    let key = account_key(ForgePlatform::Github, GITHUB_PUBLIC_HOST, FORGE_LOGIN);
    store.secrets.delete(&store.entry_name(&key)).unwrap();
    store
}

/// 带给定凭据与接单基址跑一轮（团队版、无渠道）。
pub async fn run_tick_with(
    root: &Path,
    secrets: &IntakeSecrets,
    endpoints: &Endpoints,
    forge: Option<&AccountStore>,
    now: i64,
) -> TickReport {
    let env = env_of(root, true, secrets, endpoints, None, forge, &POLICY);
    tick(&env, now).await
}

/// 直接发一条已认领的 GitHub 回写（任务同步保险箱为空）。
pub async fn send_github_now(
    root: &Path,
    forge: Option<&AccountStore>,
    effect: &ClaimedEffect,
) -> Settlement {
    let secrets = memory_secrets();
    let endpoints = Endpoints::default();
    let env = env_of(root, true, &secrets, &endpoints, None, forge, &POLICY);
    send_github(&env, effect).await
}

pub fn history_count(conn: &Connection, issue_id: &str, kind: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM issue_history WHERE issue_id = ?1 AND kind = ?2",
        [issue_id, kind],
        |row| row.get(0),
    )
    .unwrap()
}
