//! 平台目录与代码托管账号投影（不碰任务库）。带任务库的总览用例在
//! `issues/tests/connect_hub_tests.rs`，那里有现成的库和凭据夹具。

use super::catalog::{is_official_host, CatalogEntry, CATALOG, GITLAB_PUBLIC_HOST};
use super::constants::IDENTITY_FORGE_PREFIX;
use super::forge_view::{identity, identity_id};
use super::types::{
    ConnectCapabilityKind as Cap, ConnectCapabilityState as State, ConnectCategory,
    ConnectIdentity, ConnectIdentitySource, ConnectPlatformId as Id,
};
use crate::channel::config::ConnectorProvider;
use crate::forge::accounts::account_key;
use crate::forge::constants::{GITEE_PUBLIC_HOST, GITHUB_PUBLIC_HOST};
use crate::forge::types::{
    ForgeAccountInfo, ForgeAccountOrigin, ForgeCliCheckIssue, ForgePlatform,
};

const LOGIN: &str = "me-login";
const ENTERPRISE_HOST: &str = "ghe.corp.example:8443";
const ADDED_AT: &str = "2026-11-01T00:00:00Z";
const SCOPE: &str = "repo";

fn entry(platform: Id) -> &'static CatalogEntry {
    CATALOG.iter().find(|e| e.platform == platform).unwrap()
}

fn account(platform: ForgePlatform, host: &str) -> ForgeAccountInfo {
    ForgeAccountInfo {
        key: account_key(platform, host, LOGIN),
        platform,
        host: host.into(),
        login: LOGIN.into(),
        scopes: Some(vec![SCOPE.into()]),
        missing_scopes: Vec::new(),
        allow_insecure_http: false,
        token_mask: "ghp_****".into(),
        added_at: ADDED_AT.into(),
        origin: ForgeAccountOrigin::Manual,
        reauth_required: false,
        cli_check_issue: None,
    }
}

fn state_of(identity: &ConnectIdentity, kind: Cap) -> State {
    identity
        .capabilities
        .iter()
        .find(|c| c.kind == kind)
        .map(|c| c.state)
        .unwrap()
}

fn serialized<T: serde::Serialize>(value: T) -> String {
    serde_json::to_value(value)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn catalog_lists_the_agreed_platforms_in_display_order() {
    let ids: Vec<Id> = CATALOG.iter().map(|e| e.platform).collect();
    assert_eq!(
        ids,
        [
            Id::Github,
            Id::Gitlab,
            Id::Gitee,
            Id::FeishuProject,
            Id::Linear,
            Id::Lark,
            Id::Dingtalk,
            Id::Wecom,
            Id::Slack,
            Id::Discord,
            Id::Telegram,
            Id::Qq,
        ]
    );
    // 同一分组的平台排在一起：代码托管 → 任务与项目 → IM。
    let categories: Vec<ConnectCategory> = CATALOG.iter().map(|e| e.category).collect();
    let mut grouped = categories.clone();
    grouped.dedup();
    assert_eq!(
        grouped,
        [
            ConnectCategory::Forge,
            ConnectCategory::Tracker,
            ConnectCategory::Im
        ]
    );
}

#[test]
fn im_platform_ids_match_channel_provider_names() {
    let providers = [
        (Id::Lark, ConnectorProvider::Lark),
        (Id::Dingtalk, ConnectorProvider::Dingtalk),
        (Id::Wecom, ConnectorProvider::Wecom),
        (Id::Slack, ConnectorProvider::Slack),
        (Id::Discord, ConnectorProvider::Discord),
        (Id::Telegram, ConnectorProvider::Telegram),
        (Id::Qq, ConnectorProvider::Qq),
    ];
    for (id, provider) in providers {
        assert_eq!(serialized(id), serialized(provider));
        assert_eq!(entry(id).category, ConnectCategory::Im);
    }
    // 微信、Webhook 不在中心里显示。
    let im: Vec<String> = CATALOG
        .iter()
        .filter(|e| e.category == ConnectCategory::Im)
        .map(|e| serialized(e.platform))
        .collect();
    assert_eq!(im.len(), providers.len());
    assert!(!im.contains(&serialized(ConnectorProvider::Wechat)));
    assert!(!im.contains(&serialized(ConnectorProvider::Webhook)));
}

#[test]
fn catalog_marks_missing_adapters_as_planned_not_supported() {
    for e in CATALOG {
        assert!(e.planned.iter().all(|kind| !e.supports(*kind)));
        assert_eq!(e.support().len(), e.supported.len() + e.planned.len());
    }
    assert!(entry(Id::Linear).supported.is_empty());
    assert!(entry(Id::Linear).support().iter().all(|c| !c.supported));
    assert!(entry(Id::Gitlab).supports(Cap::Ci));
    assert!(!entry(Id::Gitlab).supports(Cap::IssueSync));
    assert!(!entry(Id::Gitee).supports(Cap::Ci));
    assert!(entry(Id::Lark).supports(Cap::IssueIntake));
    assert!(!entry(Id::Slack).supports(Cap::IssueIntake));
}

#[test]
fn official_hosts_ignore_case_and_whitespace() {
    assert!(is_official_host(ForgePlatform::Github, " GitHub.com "));
    assert!(is_official_host(ForgePlatform::Gitlab, GITLAB_PUBLIC_HOST));
    assert!(!is_official_host(ForgePlatform::Gitlab, GITHUB_PUBLIC_HOST));
    assert!(!is_official_host(ForgePlatform::Github, ENTERPRISE_HOST));
}

#[test]
fn github_account_with_known_scopes_can_do_everything() {
    let account = account(ForgePlatform::Github, GITHUB_PUBLIC_HOST);
    let view = identity(&account, entry(Id::Github));
    assert_eq!(view.id, format!("{IDENTITY_FORGE_PREFIX}{}", account.key));
    assert_eq!(view.id, identity_id(&account.key));
    assert_eq!(
        view.forge_account_key.as_deref(),
        Some(account.key.as_str())
    );
    assert_eq!(view.display_name.as_deref(), Some(LOGIN));
    assert_eq!(view.added_at.as_deref(), Some(ADDED_AT));
    assert!(view.official);
    assert_eq!(view.source, ConnectIdentitySource::ManualToken);
    for kind in [Cap::Repository, Cap::Ci, Cap::IssueSync, Cap::IssueIntake] {
        assert_eq!(state_of(&view, kind), State::Available);
    }
}

#[test]
fn account_state_goes_reauth_then_missing_scope_then_unverified() {
    let github = entry(Id::Github);
    let mut account = account(ForgePlatform::Github, GITHUB_PUBLIC_HOST);
    account.scopes = None;
    assert_eq!(
        state_of(&identity(&account, github), Cap::Ci),
        State::Unverified
    );
    account.scopes = Some(Vec::new());
    account.missing_scopes = vec![SCOPE.into()];
    let view = identity(&account, github);
    assert_eq!(state_of(&view, Cap::Repository), State::MissingScope);
    assert_eq!(view.missing_scopes, [SCOPE]);
    account.reauth_required = true;
    assert_eq!(
        state_of(&identity(&account, github), Cap::IssueSync),
        State::NeedsReauth
    );
}

#[test]
fn enterprise_github_account_cannot_be_used_for_tasks() {
    let account = account(ForgePlatform::Github, ENTERPRISE_HOST);
    let view = identity(&account, entry(Id::Github));
    assert!(!view.official);
    assert_eq!(view.host.as_deref(), Some(ENTERPRISE_HOST));
    assert_eq!(state_of(&view, Cap::Repository), State::Available);
    assert_eq!(state_of(&view, Cap::Ci), State::Available);
    assert_eq!(state_of(&view, Cap::IssueSync), State::Unsupported);
    assert_eq!(state_of(&view, Cap::IssueIntake), State::Unsupported);
}

#[test]
fn gitlab_and_gitee_show_unsupported_capabilities_even_when_reauth_is_needed() {
    let mut gitlab = account(ForgePlatform::Gitlab, GITLAB_PUBLIC_HOST);
    gitlab.origin = ForgeAccountOrigin::GhImport;
    gitlab.reauth_required = true;
    let view = identity(&gitlab, entry(Id::Gitlab));
    assert_eq!(view.source, ConnectIdentitySource::GhImport);
    assert_eq!(state_of(&view, Cap::Ci), State::NeedsReauth);
    assert_eq!(state_of(&view, Cap::IssueSync), State::Unsupported);

    let mut gitee = account(ForgePlatform::Gitee, GITEE_PUBLIC_HOST);
    gitee.origin = ForgeAccountOrigin::DeviceFlow;
    let view = identity(&gitee, entry(Id::Gitee));
    assert_eq!(view.source, ConnectIdentitySource::DeviceFlow);
    assert_eq!(state_of(&view, Cap::Repository), State::Available);
    assert_eq!(state_of(&view, Cap::Ci), State::Unsupported);
    assert_eq!(state_of(&view, Cap::IssueIntake), State::Unsupported);

    // Q-150：从 GitLab CLI 导入的副本、跟随 GitHub CLI 登录的账号各有自己的来源。
    let mut imported = account(ForgePlatform::Gitlab, GITLAB_PUBLIC_HOST);
    imported.origin = ForgeAccountOrigin::GlabImport;
    let view = identity(&imported, entry(Id::Gitlab));
    assert_eq!(view.source, ConnectIdentitySource::GlabImport);

    let mut following = account(ForgePlatform::Github, GITHUB_PUBLIC_HOST);
    following.origin = ForgeAccountOrigin::GhReference;
    let view = identity(&following, entry(Id::Github));
    assert_eq!(view.source, ConnectIdentitySource::GhReference);
    let text = serde_json::to_string(&view).unwrap();
    assert!(text.contains("\"source\":\"gh_reference\""), "{text}");
    assert!(
        !text.contains("cliCheckIssue"),
        "没有提示时不出这个键：{text}"
    );

    // Q-165：核对不了 gh 的原因原样带到身份上；能力状态不变（令牌还在用）。
    following.cli_check_issue = Some(ForgeCliCheckIssue::NotInstalled);
    let warned = identity(&following, entry(Id::Github));
    assert_eq!(
        warned.cli_check_issue,
        Some(ForgeCliCheckIssue::NotInstalled)
    );
    assert_eq!(warned.capabilities, view.capabilities);
    let text = serde_json::to_string(&warned).unwrap();
    assert!(
        text.contains("\"cliCheckIssue\":\"not_installed\""),
        "{text}"
    );
}
