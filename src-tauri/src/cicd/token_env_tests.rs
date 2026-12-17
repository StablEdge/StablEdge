use super::*;
use crate::cicd::store::CicdStore;
use crate::forge::store::{AccountStore, MemorySecretStore};
use serde_json::json;
use std::sync::Arc;
use tempfile::tempdir;

fn account(platform: ForgePlatform, host: &str, login: &str) -> ForgeAccountInfo {
    ForgeAccountInfo {
        key: format!("{platform:?}|{host}|{login}"),
        platform,
        host: host.into(),
        login: login.into(),
        scopes: None,
        missing_scopes: Vec::new(),
        allow_insecure_http: false,
        token_mask: "****".into(),
        added_at: "2026-10-26T00:00:00Z".into(),
        origin: Default::default(),
        reauth_required: false,
        cli_check_issue: None,
    }
}

fn ctx(root: &Path) -> Ctx {
    Ctx {
        accounts: AccountStore::new(
            root,
            "user-hash".into(),
            Arc::new(MemorySecretStore::default()),
        ),
        store: CicdStore::new(root),
    }
}

#[test]
fn split_keeps_token_envs_apart() {
    let names = vec![
        "GH_TOKEN".to_string(),
        "OPENAI_API_KEY".into(),
        "GITLAB_TOKEN".into(),
    ];
    let (tokens, rest) = split(&names);
    assert_eq!(tokens, vec!["GH_TOKEN", "GITLAB_TOKEN"]);
    assert_eq!(rest, vec!["OPENAI_API_KEY"]);
    assert!(token_env("GH_TOKEN").is_some());
    assert!(token_env("GH_TOKENX").is_none());
}

#[test]
fn preset_entries_reflect_connected_accounts() {
    let accounts = vec![account(ForgePlatform::Github, "github.com", "octo")];
    let entries = preset_entries(&accounts);
    assert_eq!(entries.len(), TOKEN_ENVS.len());
    let gh = &entries[0];
    assert_eq!(gh.name, "GH_TOKEN");
    assert!(gh.available);
    assert_eq!(gh.description, "octo@github.com");
    assert_eq!(gh.source.as_deref(), Some(c::TOKEN_ENV_SOURCE));
    assert!(gh.created_at_ms > 0);
    let gitlab = &entries[1];
    assert!(!gitlab.available);
    assert!(gitlab.description.is_empty());
}

#[test]
fn pick_account_prefers_aligned_then_default_host() {
    let gh = token_env("GH_TOKEN").expect("gh");
    let personal = account(ForgePlatform::Github, "github.com", "me");
    let enterprise = account(ForgePlatform::Github, "ghe.corp.com", "corp");
    let accounts = vec![personal.clone(), enterprise.clone()];
    assert_eq!(
        pick_account(gh, Some(&enterprise), &accounts)
            .expect("aligned")
            .key,
        enterprise.key
    );
    let gitlab = account(ForgePlatform::Gitlab, "gitlab.com", "lab");
    assert_eq!(
        pick_account(gh, Some(&gitlab), &accounts)
            .expect("fallback")
            .key,
        personal.key
    );
    let error = pick_account(gh, None, &[enterprise]).expect_err("missing");
    assert_eq!(error.code, crate::forge::codes::ACCOUNT_REQUIRED);
    assert!(error.message.contains("设置 › 远程"));
    assert!(error.message.contains("GitHub"));
}

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|name| name.to_string()).collect()
}

/// V3-6：没连账号时即使本对话未授权，也先返回 FORGE_ACCOUNT_REQUIRED，不返回授权要求（不弹卡）。
#[tokio::test]
async fn prepare_without_account_rejects_before_asking_grant() {
    let dir = tempdir().expect("tempdir");
    let ctx = ctx(dir.path());
    let thread = "thread-v36-no-account";
    for token in ["GH_TOKEN", "GITLAB_TOKEN"] {
        let error = prepare_values(&ctx, &names(&[token]), dir.path(), Some(thread))
            .await
            .expect_err("no account");
        assert_eq!(error.code, crate::forge::codes::ACCOUNT_REQUIRED);
        assert!(error.message.contains(token));
    }
    assert!(!granted(&ctx, thread));

    // 一个变量有账号、另一个没有：同样先拒，不进入授权。
    ctx.accounts
        .save(
            account(ForgePlatform::Github, "github.com", "me"),
            "ghp_secret",
        )
        .expect("save");
    let error = prepare_values(
        &ctx,
        &names(&["GH_TOKEN", "GITLAB_TOKEN"]),
        dir.path(),
        Some(thread),
    )
    .await
    .expect_err("gitlab missing");
    assert_eq!(error.code, crate::forge::codes::ACCOUNT_REQUIRED);
}

/// 已连账号：未授权时照常要求授权（弹卡），授权后注入默认主机账号的令牌。
#[tokio::test]
async fn prepare_with_account_asks_grant_then_injects() {
    let dir = tempdir().expect("tempdir");
    let ctx = ctx(dir.path());
    ctx.accounts
        .save(
            account(ForgePlatform::Github, "github.com", "me"),
            "ghp_secret",
        )
        .expect("save");
    let thread = "thread-v36-with-account";
    let gh = names(&["GH_TOKEN"]);
    let error = prepare_values(&ctx, &gh, dir.path(), Some(thread))
        .await
        .expect_err("needs grant");
    assert_eq!(error.code, codes::TOKEN_GRANT_REQUIRED);
    let error = prepare_values(&ctx, &gh, dir.path(), None)
        .await
        .expect_err("no thread");
    assert_eq!(error.code, codes::TOKEN_GRANT_REQUIRED);

    grant(&ctx, thread).expect("grant");
    let values = prepare_values(&ctx, &gh, dir.path(), Some(thread))
        .await
        .expect("values");
    assert_eq!(values.len(), 1);
    assert_eq!(values[0].name, "GH_TOKEN");
    assert_eq!(values[0].value, "ghp_secret");
}

#[tokio::test]
async fn disconnect_without_thread_removes_platform_accounts() {
    let dir = tempdir().expect("tempdir");
    let ctx = ctx(dir.path());
    ctx.accounts
        .save(account(ForgePlatform::Github, "github.com", "me"), "a")
        .expect("save");
    ctx.accounts
        .save(account(ForgePlatform::Gitlab, "gitlab.com", "lab"), "b")
        .expect("save");
    assert_eq!(
        disconnect(&ctx, "GH_TOKEN", None)
            .await
            .expect("disconnect"),
        1
    );
    let left = ctx.accounts.list().expect("list");
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].platform, ForgePlatform::Gitlab);
}

#[test]
fn grant_is_persisted_for_cicd_conversation_and_in_memory_otherwise() {
    let dir = tempdir().expect("tempdir");
    let ctx = ctx(dir.path());
    let file = json!({
        "version": c::STORE_VERSION,
        "conversations": [{
            "threadId": "thread-cicd",
            "workspaceUuid": "ws",
            "repoRoot": "D:/repo",
            "createdAt": 1,
        }],
    });
    ctx.store
        .write(c::CONVERSATIONS_FILE, &file)
        .expect("write");

    assert!(require_grant(&ctx, Some("thread-cicd")).is_err());
    assert!(require_grant(&ctx, None).is_err());
    grant(&ctx, "thread-cicd").expect("grant");
    assert!(
        ctx.store
            .conversation("thread-cicd")
            .expect("read")
            .expect("bound")
            .token_grant
    );
    assert!(require_grant(&ctx, Some("thread-cicd")).is_ok());

    let plain = "thread-plain-token-env-test";
    assert_eq!(
        require_grant(&ctx, Some(plain))
            .expect_err("needs grant")
            .code,
        codes::TOKEN_GRANT_REQUIRED
    );
    grant(&ctx, plain).expect("grant");
    assert!(granted(&ctx, plain));
}
