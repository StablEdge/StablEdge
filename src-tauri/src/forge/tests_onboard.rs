//! 快速接入测试：从 GitHub CLI 导入（Q333）、Keyring 槽位信封兼容、账号来源字段。

use serde_json::json;

use super::accounts::verify_account;
use super::cli::{CliHost, CliOutput, CliRunError};
use super::codes;
use super::gh_import::{token_args, token_args_legacy, token_from_output};
use super::secret_slot::{self, OAuthSecret, SlotSecret, OAUTH_SLOT_KIND};
use super::tests::{add_input, assert_no_token, fixture, seed, TOKEN};
use super::tests_mock::{json as reply, MockServer};
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgePlatform};

pub fn out(success: bool, stdout: &str, stderr: &str) -> Result<CliOutput, CliRunError> {
    Ok(CliOutput {
        success,
        stdout: stdout.as_bytes().to_vec(),
        stderr: stderr.as_bytes().to_vec(),
    })
}

pub fn cli_host(raw: &str) -> CliHost {
    CliHost::parse(raw, false).unwrap()
}

fn github_com() -> CliHost {
    cli_host("github.com")
}

#[test]
fn gh_args_are_fixed_and_never_refresh() {
    assert_eq!(
        token_args(&github_com()),
        vec!["auth", "token", "--hostname", "github.com", "--no-refresh"]
    );
    assert_eq!(
        token_args_legacy(&github_com()),
        vec!["auth", "token", "--hostname", "github.com"]
    );
    // 主机是唯一来自用户的参数：规范化之后原样放在 `--hostname` 后面。
    let enterprise = cli_host("https://GHE.Corp.example:8443/");
    assert_eq!(
        token_args(&enterprise),
        vec![
            "auth",
            "token",
            "--hostname",
            "ghe.corp.example:8443",
            "--no-refresh"
        ]
    );
}

#[test]
fn gh_output_maps_to_token_or_specific_codes() {
    let host = github_com();
    let token = format!("{TOKEN}\n");
    assert_eq!(
        token_from_output(out(true, &token, ""), &host).unwrap(),
        TOKEN
    );
    let cases = [
        (Err(CliRunError::NotFound), codes::GH_NOT_INSTALLED),
        (Err(CliRunError::Timeout), codes::GH_FAILED),
        (Err(CliRunError::Io), codes::GH_FAILED),
        (
            out(false, "", "no oauth token found for github.com"),
            codes::GH_NOT_LOGGED_IN,
        ),
        (
            out(
                false,
                "",
                "You are not logged into any GitHub hosts. To log in, run: gh auth login",
            ),
            codes::GH_NOT_LOGGED_IN,
        ),
        (out(true, "  \n", ""), codes::GH_NOT_LOGGED_IN),
        (
            out(false, "", "unknown flag: --no-refresh"),
            codes::GH_FAILED,
        ),
        (out(false, "", "boom"), codes::GH_FAILED),
        (
            out(true, "gho_abc123\n", "This token will expire in 8 hours"),
            codes::GH_TOKEN_EXPIRING,
        ),
        (out(true, "ghu_abc123\n", ""), codes::GH_TOKEN_EXPIRING),
    ];
    for (outcome, code) in cases {
        let err = token_from_output(outcome, &host).unwrap_err();
        assert_eq!(err.code, code);
    }
    assert!(
        token_from_output(Err(CliRunError::Timeout), &host)
            .unwrap_err()
            .retryable
    );
}

#[test]
fn gh_not_logged_in_names_the_host_asked_for() {
    let enterprise = cli_host("ghe.corp.example");
    for outcome in [
        out(false, "", "no oauth token found for ghe.corp.example"),
        out(true, "\n", ""),
    ] {
        let err = token_from_output(outcome, &enterprise).unwrap_err();
        assert_eq!(err.code, codes::GH_NOT_LOGGED_IN);
        assert!(err.message.contains("ghe.corp.example"), "{}", err.message);
        assert!(!err.message.contains("github.com"), "{}", err.message);
    }
}

#[test]
fn gh_errors_never_echo_token_or_stderr() {
    let host = github_com();
    let stderr = format!("secret-stderr {TOKEN} will expire");
    let err = token_from_output(out(true, &format!("{TOKEN}\n"), &stderr), &host).unwrap_err();
    assert_no_token(&err.message);
    assert!(!err.message.contains("secret-stderr"));
    let err = token_from_output(out(false, TOKEN, "secret-stderr"), &host).unwrap_err();
    assert_no_token(&err.message);
    assert!(!err.message.contains("secret-stderr"));
}

#[tokio::test]
async fn gh_import_verifies_like_manual_and_records_origin() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/user",
        vec![reply(200, json!({"login": "alice"})).header("x-oauth-scopes", "repo, read:org")],
    );
    let fx = fixture(&server);
    let input = add_input(ForgePlatform::Github, "github.com");
    let account = verify_account(&fx.store, &input, ForgeAccountOrigin::GhImport)
        .await
        .unwrap();
    assert_eq!(account.origin, ForgeAccountOrigin::GhImport);
    assert!(account.missing_scopes.is_empty());
    assert_eq!(fx.secrets.len(), 0, "校验阶段不写 Keyring");
    fx.store.save(account.clone(), TOKEN).unwrap();
    assert_eq!(fx.store.token(&account.key).unwrap(), TOKEN);
    let listed = fx.store.list().unwrap();
    assert_eq!(listed[0].origin, ForgeAccountOrigin::GhImport);
    let text = serde_json::to_string(&listed).unwrap();
    assert!(text.contains("\"origin\":\"gh_import\""));
    assert_no_token(&text);
}

#[tokio::test]
async fn gh_import_rejects_invalid_token() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/user",
        vec![reply(401, json!({"message": "Bad credentials"}))],
    );
    let fx = fixture(&server);
    let input = add_input(ForgePlatform::Github, "github.com");
    let err = verify_account(&fx.store, &input, ForgeAccountOrigin::GhImport)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::TOKEN_INVALID);
    assert_eq!(fx.secrets.len(), 0);
}

#[test]
fn old_index_without_new_fields_reads_as_manual() {
    let raw = json!({
        "key": "github/github.com/alice", "platform": "github", "host": "github.com",
        "login": "alice", "scopes": null, "missingScopes": [], "allowInsecureHttp": false,
        "tokenMask": "ghp_****", "addedAt": "2026-01-01T00:00:00Z"
    });
    let account: ForgeAccountInfo = serde_json::from_value(raw).unwrap();
    assert_eq!(account.origin, ForgeAccountOrigin::Manual);
    assert!(!account.reauth_required);
}

pub fn oauth_secret(access: &str, refresh: &str, expires_at: i64) -> SlotSecret {
    SlotSecret::OAuth(OAuthSecret {
        kind: OAUTH_SLOT_KIND.into(),
        access_token: access.into(),
        refresh_token: refresh.into(),
        expires_at,
        refresh_expires_at: Some(expires_at + 1000),
        client_id: "cid".into(),
    })
}

#[test]
fn slot_envelope_round_trips_and_plain_stays_plain() {
    let secret = oauth_secret("ghu_access", "ghr_refresh", 42);
    let raw = secret_slot::encode(&secret);
    assert_eq!(secret_slot::decode(&raw), secret);
    assert_eq!(secret_slot::decode(&raw).access_token(), "ghu_access");
    assert_eq!(secret_slot::decode(TOKEN), SlotSecret::Plain(TOKEN.into()));
    // 形似 JSON 但不是本信封的内容按原文处理。
    let other = r#"{"kind":"other","x":1}"#;
    assert_eq!(secret_slot::decode(other), SlotSecret::Plain(other.into()));
    let debug = format!("{secret:?} {:?}", SlotSecret::Plain(TOKEN.into()));
    assert!(!debug.contains("ghu_access") && !debug.contains("ghr_refresh"));
    assert_no_token(&debug);
}

#[tokio::test]
async fn store_reads_access_token_from_envelope_and_legacy_plain() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    let legacy = seed(&fx, ForgePlatform::Github, "github.com", "alice");
    assert_eq!(fx.store.token(&legacy.key).unwrap(), TOKEN);
    let mut device = seed(&fx, ForgePlatform::Github, "github.com", "bob");
    device.origin = ForgeAccountOrigin::DeviceFlow;
    fx.store
        .save_secret(device.clone(), &oauth_secret("ghu_a", "ghr_r", 42))
        .unwrap();
    assert_eq!(fx.store.token(&device.key).unwrap(), "ghu_a");
    fx.store
        .replace_secret(&device.key, &oauth_secret("ghu_b", "ghr_s", 99))
        .unwrap();
    assert_eq!(fx.store.token(&device.key).unwrap(), "ghu_b");
    fx.store.mark_reauth_required(&device.key).unwrap();
    assert_eq!(
        fx.store.token(&device.key).unwrap_err().code,
        codes::ACCOUNT_REQUIRED
    );
    let found = fx.store.find(&device.key).unwrap();
    assert!(found.reauth_required);
    fx.store.remove(&device.key).unwrap();
    let err = fx
        .store
        .replace_secret(&device.key, &oauth_secret("ghu_c", "ghr_t", 1))
        .unwrap_err();
    assert_eq!(err.code, codes::ACCOUNT_REQUIRED);
    assert_eq!(fx.secrets.len(), 1, "已删账号不留孤儿条目");
}
