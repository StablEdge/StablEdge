//! 命令行工具登录的测试（Q-150 / Q-151）：交给 CLI 的主机、「跟随 GitHub CLI 登录」的核对规则
//! （从 GitLab CLI 导入的判据在 `tests_glab_import`）。都不起子进程：读 CLI 和核对结果是分开的两步，这里只测后一步。

use serde_json::json;

use super::cli::CliHost;
use super::codes;
use super::gh_reference::{classify, mark_checked, reconcile, GhLogin};
use super::oauth::refresh;
use super::secret_slot::SlotSecret;
use super::tests::{assert_no_token, fixture, seed, Fixture, TOKEN};
use super::tests_mock::{json as reply, MockServer};
use super::tests_onboard::cli_host;
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgeError, ForgePlatform};

const NEW_TOKEN: &str = "gho_FOLLOWEDFROMGH0123456789";

#[test]
fn cli_host_is_normalized_and_never_an_option() {
    assert_eq!(
        cli_host(" GitLab.Corp.example ").as_str(),
        "gitlab.corp.example"
    );
    assert_eq!(
        cli_host("https://gitlab.corp.example:8443/").as_str(),
        "gitlab.corp.example:8443"
    );
    for bad in [
        "",
        "-oProxyCommand=x",
        "--hostname",
        "git.corp/group",
        "u:p@git.corp",
    ] {
        let err = CliHost::parse(bad, false).unwrap_err();
        assert_eq!(err.code, codes::INVALID_INPUT, "{bad}");
    }
    // 明文 http 主机要先确认过才行，和添加账号时一样。
    let err = CliHost::parse("http://git.corp.local", false).unwrap_err();
    assert_eq!(err.code, codes::INSECURE_HOST);
    assert_eq!(
        CliHost::parse("http://git.corp.local", true)
            .unwrap()
            .as_str(),
        "git.corp.local"
    );
}

#[test]
fn gh_answers_are_classified() {
    assert_eq!(classify(Ok(TOKEN.into())), GhLogin::Token(TOKEN.into()));
    let cases = [
        (codes::GH_NOT_LOGGED_IN, GhLogin::NotLoggedIn),
        (codes::GH_TOKEN_EXPIRING, GhLogin::ShortLived),
        (codes::GH_NOT_INSTALLED, GhLogin::Unavailable),
        (codes::GH_FAILED, GhLogin::Unavailable),
        (codes::INVALID_INPUT, GhLogin::Unavailable),
    ];
    for (code, expected) in cases {
        let answer = classify(Err(ForgeError::new(code, "x".into())));
        assert_eq!(answer, expected, "{code}");
    }
}

/// 一个跟随 GitHub CLI 登录的账号，缓存的令牌是 [`TOKEN`]。
fn seed_reference(fx: &Fixture, login: &str) -> ForgeAccountInfo {
    let mut account = seed(fx, ForgePlatform::Github, "github.com", login);
    account.origin = ForgeAccountOrigin::GhReference;
    fx.store.save(account.clone(), TOKEN).unwrap();
    account
}

fn user(login: &str) -> super::tests_mock::MockResponse {
    reply(200, json!({ "login": login })).header("x-oauth-scopes", "repo, read:org")
}

async fn assert_detached(fx: &Fixture, account: &ForgeAccountInfo, login: GhLogin) {
    let err = reconcile(&fx.store, account, TOKEN.into(), login)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::REAUTH_REQUIRED);
    assert_no_token(&err.message);
    assert!(!err.message.contains(NEW_TOKEN));
    assert!(fx.store.find(&account.key).unwrap().reauth_required);
    assert_eq!(
        fx.store.token(&account.key).unwrap_err().code,
        codes::ACCOUNT_REQUIRED,
        "缓存的令牌已删除"
    );
}

#[tokio::test]
async fn reference_keeps_cached_token_when_gh_agrees_or_cannot_run() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    let account = seed_reference(&fx, "alice");
    for login in [GhLogin::Token(TOKEN.into()), GhLogin::Unavailable] {
        let (token, replaced) = reconcile(&fx.store, &account, TOKEN.into(), login)
            .await
            .unwrap();
        assert_eq!((token.as_str(), replaced), (TOKEN, false));
    }
    assert!(server.hits().is_empty(), "令牌没变就不去问平台");
    assert!(!fx.store.find(&account.key).unwrap().reauth_required);
}

#[tokio::test]
async fn reference_follows_new_token_of_the_same_login_in_place() {
    let server = MockServer::start().await;
    // 平台回的账号名大小写可能和登记时不同：仍是同一个人。
    server.on("GET", "/user", vec![user("Alice")]);
    let fx = fixture(&server);
    let account = seed_reference(&fx, "alice");
    let later = seed(&fx, ForgePlatform::Github, "github.com", "bob");
    let login = GhLogin::Token(NEW_TOKEN.into());
    let (token, replaced) = reconcile(&fx.store, &account, TOKEN.into(), login)
        .await
        .unwrap();
    assert_eq!((token.as_str(), replaced), (NEW_TOKEN, true));
    assert_eq!(fx.store.token(&account.key).unwrap(), NEW_TOKEN);
    // `SlotSecret` 故意不实现 Debug（免得令牌进断言输出），所以不用 assert_eq。
    assert!(fx.store.secret(&account.key).unwrap() == SlotSecret::Plain(NEW_TOKEN.into()));
    let listed = fx.store.list().unwrap();
    let keys: Vec<&str> = listed.iter().map(|a| a.key.as_str()).collect();
    assert_eq!(
        keys,
        vec![account.key.as_str(), later.key.as_str()],
        "登记顺序不变"
    );
    let followed = &listed[0];
    assert_eq!(followed.login, "alice", "账号名和键沿用登记时的");
    assert_eq!(followed.added_at, account.added_at);
    assert_eq!(followed.origin, ForgeAccountOrigin::GhReference);
    assert_eq!(followed.token_mask, "gho_****");
    assert_eq!(
        followed.scopes,
        Some(vec!["repo".into(), "read:org".into()])
    );
    assert!(!followed.reauth_required);
    assert_eq!(
        fx.store.token(&later.key).unwrap(),
        TOKEN,
        "别的账号不受影响"
    );
    let text = serde_json::to_string(&listed).unwrap();
    assert!(text.contains("\"origin\":\"gh_reference\""));
    assert_no_token(&text);
    assert!(!text.contains(NEW_TOKEN));
}

#[tokio::test]
async fn reference_is_detached_when_gh_switched_to_another_login() {
    let server = MockServer::start().await;
    server.on("GET", "/user", vec![user("mallory")]);
    let fx = fixture(&server);
    let account = seed_reference(&fx, "alice");
    assert_detached(&fx, &account, GhLogin::Token(NEW_TOKEN.into())).await;
    assert_eq!(fx.secrets.len(), 0, "别人的令牌没有存下来");
}

#[tokio::test]
async fn reference_is_detached_when_platform_rejects_the_new_token() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/user",
        vec![reply(401, json!({"message": "Bad credentials"}))],
    );
    let fx = fixture(&server);
    let account = seed_reference(&fx, "alice");
    assert_detached(&fx, &account, GhLogin::Token(NEW_TOKEN.into())).await;
}

#[tokio::test]
async fn reference_is_detached_when_gh_logged_out_or_went_short_lived() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    for (name, login) in [
        ("alice", GhLogin::NotLoggedIn),
        ("bob", GhLogin::ShortLived),
    ] {
        let account = seed_reference(&fx, name);
        assert_detached(&fx, &account, login).await;
    }
    assert!(server.hits().is_empty());
}

#[tokio::test]
async fn reference_keeps_cached_token_when_platform_is_unreachable() {
    let server = MockServer::start().await;
    let mut fx = fixture(&server);
    let account = seed_reference(&fx, "alice");
    // 指向一个没有监听的端口：新令牌核对不了，既不换也不停用。
    fx.store.api_base_override = Some("http://127.0.0.1:9".into());
    let login = GhLogin::Token(NEW_TOKEN.into());
    let (token, replaced) = reconcile(&fx.store, &account, TOKEN.into(), login)
        .await
        .unwrap();
    assert_eq!((token.as_str(), replaced), (TOKEN, false));
    assert!(!fx.store.find(&account.key).unwrap().reauth_required);
    assert_eq!(fx.store.token(&account.key).unwrap(), TOKEN);
}

#[tokio::test]
async fn fresh_token_skips_gh_for_ordinary_accounts_and_recent_checks() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    // 手填、导入的副本：从不问 gh（force 也一样）。
    let manual = seed(&fx, ForgePlatform::Github, "github.com", "carol");
    let (token, replaced) = refresh::fresh_token(&fx.store, &manual.key, true)
        .await
        .unwrap();
    assert_eq!((token.as_str(), replaced), (TOKEN, false));
    // 跟随 gh 的账号刚核对过：间隔内直接用缓存，不起子进程。
    // 核对时刻按账号记在进程内，别的用例不用这个账号名，免得互相清掉记录。
    let account = seed_reference(&fx, "dave");
    mark_checked(&fx.store.entry_name(&account.key));
    let (token, replaced) = refresh::fresh_token(&fx.store, &account.key, false)
        .await
        .unwrap();
    assert_eq!((token.as_str(), replaced), (TOKEN, false));
    assert!(server.hits().is_empty());
}

#[tokio::test]
async fn replace_account_refuses_removed_accounts() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    let account = seed_reference(&fx, "alice");
    fx.store.remove(&account.key).unwrap();
    let err = fx
        .store
        .replace_account(account.clone(), NEW_TOKEN)
        .unwrap_err();
    assert_eq!(err.code, codes::ACCOUNT_REQUIRED);
    assert_eq!(fx.secrets.len(), 0, "已删账号不留孤儿条目");
    assert!(fx.store.list().unwrap().is_empty());
}
