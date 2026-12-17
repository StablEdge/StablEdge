use super::*;
use crate::msg::RemoteError;
use crate::protocol::codes;

fn begin_reply() -> Value {
    json!({
        "flow_id": "0123456789abcdef0123456789abcdef",
        "authorization_url": "https://auth.example/authorize?client_id=x&state=s",
        "redirect_uri": "http://127.0.0.1:49152/callback",
        "expires_at": 1_700_000_300_000_i64,
        "browser_opened": false,
        "manual_paste": true,
    })
}

#[test]
fn ssh_never_opens_a_browser() {
    assert_eq!(open_browser(true), OPEN_NEVER);
    assert_eq!(open_browser(false), OPEN_AUTO);
    assert_eq!((OPEN_AUTO, OPEN_NEVER), ("auto", "never"));
}

#[test]
fn begin_params_per_domain() {
    let plugin = begin_params(Domain::Plugin, "mail", Some("google"), true, true);
    assert_eq!(
        plugin,
        json!({"plugin_id": "mail", "credential_id": "google", "open_browser": "never"})
    );
    let mcp = begin_params(Domain::Mcp, "jira", Some("ignored"), false, true);
    assert_eq!(mcp, json!({"server_id": "jira", "open_browser": "auto"}));
    // 二维码只给设备码类，而且要调用方说窗口够宽。
    let forge = begin_params(Domain::Forge, "github.com", None, true, true);
    assert_eq!(forge, json!({"host": "github.com", "qr": true}));
    let cli = begin_params(Domain::Cli, "gh", None, false, false);
    assert_eq!(cli, json!({"entry_id": "gh"}));
    // `/forge-login` 不写主机：不带 host，宿主按默认。
    assert_eq!(
        begin_params(Domain::Forge, "", None, false, false),
        json!({})
    );
}

#[test]
fn events_and_methods_line_up() {
    for domain in Domain::ALL {
        assert_eq!(Domain::of_event(domain.completed_event()), Some(domain));
        assert_eq!(domain.manual_method().is_some(), !domain.device_code());
    }
    assert_eq!(Domain::of_event("plugin.oauth.pending"), None);
    assert_eq!(Domain::Plugin.begin_method(), "plugin.oauth.begin");
    assert_eq!(Domain::Cli.cancel_method(), "cli.login.cancel");
    assert_eq!(Domain::Cli.completed_event(), "cli.oauth.completed");
}

#[test]
fn credentials_need_an_id() {
    let v = json!([
        {"credential_id": "google", "kind": "oauth2", "status": "authorized"},
        {"credential_id": "slack", "status": "reauth_required", "needs_client_secret": true},
        {"kind": "oauth2", "status": "not_authorized"},
    ]);
    let list = parse_credentials(&v);
    assert_eq!(list.len(), 2);
    assert!(list[0].authorized());
    assert!(!list[1].authorized() && list[1].needs_client_secret);
    assert_eq!(list[1].status_key(), "tui:oauth.status.reauthRequired");
    let unknown = Credential {
        status: "later".to_owned(),
        ..list[0].clone()
    };
    assert_eq!(unknown.status_key(), "tui:oauth.status.notAuthorized");
    // 也认包在 `credentials` 里的。
    assert_eq!(parse_credentials(&json!({ "credentials": v })).len(), 2);
    assert!(parse_credentials(&json!({})).is_empty());
}

#[test]
fn flow_parses_and_paste_needs_the_host_too() {
    let flow = Flow::parse(Domain::Plugin, &begin_reply(), true).expect("好结果");
    assert_eq!(flow.flow_id.len(), 32);
    assert!(flow.url.starts_with("https://auth.example/"));
    assert!(flow.manual_paste && !flow.browser_opened);
    assert!(flow.user_code.is_none() && flow.qr_modules.is_none());
    assert!(
        !Flow::parse(Domain::Plugin, &begin_reply(), false)
            .expect("好")
            .manual_paste
    );
    // 设备码类没有粘回来这一说。
    assert!(
        !Flow::parse(Domain::Forge, &begin_reply(), true)
            .expect("好")
            .manual_paste
    );
    let mut bad = begin_reply();
    bad["flow_id"] = json!("");
    assert!(Flow::parse(Domain::Plugin, &bad, true).is_none());
}

#[test]
fn device_flow_takes_the_verification_url_and_a_square_qr() {
    let v = json!({
        "flow_id": "f1", "verification_url": "https://github.com/login/device",
        "user_code": "ABCD-1234", "expires_at": 0, "interval": 5,
        "qr_modules": [[true, false], [false, true]],
    });
    let flow = Flow::parse(Domain::Forge, &v, true).expect("好结果");
    assert_eq!(flow.url, "https://github.com/login/device");
    assert_eq!(flow.user_code.as_deref(), Some("ABCD-1234"));
    assert_eq!(flow.qr_modules.as_ref().map(Vec::len), Some(2));
    let mut ragged = v;
    ragged["qr_modules"] = json!([[true, false], [true]]);
    assert!(Flow::parse(Domain::Forge, &ragged, true)
        .expect("好结果")
        .qr_modules
        .is_none());
}

#[test]
fn countdown_rounds_up_and_stops_at_zero() {
    assert_eq!(left_secs(0, 5_000), None);
    assert_eq!(left_secs(10_000, 8_500), Some(2));
    assert_eq!(left_secs(10_000, 10_000), Some(0));
    assert_eq!(left_secs(10_000, 99_000), Some(0));
}

#[test]
fn completed_ok_and_failure() {
    let ok = json!({"flow_id": "f1", "plugin_id": "mail", "ok": true});
    let done = parse_completed(events::PLUGIN_OAUTH_COMPLETED, &ok).expect("认得");
    assert_eq!((done.domain, done.flow_id.as_str()), (Domain::Plugin, "f1"));
    assert!(done.outcome.is_ok());
    let failed = json!({
        "flow_id": "f2", "ok": false, "error_code": codes::OAUTH_FLOW_NOT_FOUND,
        "message_key": "tui:oauth.status.pending", "params": {"name": "mail"},
    });
    let done = parse_completed(events::MCP_OAUTH_COMPLETED, &failed).expect("认得");
    let error = done.outcome.expect_err("失败");
    assert_eq!(error.code, codes::OAUTH_FLOW_NOT_FOUND);
    assert_eq!(
        error.message_key.as_deref(),
        Some("tui:oauth.status.pending")
    );
    assert_eq!(error.params, vec![("name".to_owned(), "mail".to_owned())]);
    assert!(parse_completed(events::STREAM, &ok).is_none());
    assert!(parse_completed(events::PLUGIN_OAUTH_COMPLETED, &json!({"ok": true})).is_none());
}

#[test]
fn failure_without_text_names_the_code() {
    let error = RemoteError {
        code: "X_FAILED".to_owned(),
        ..RemoteError::default()
    };
    assert!(failure_text(&error).contains("X_FAILED"));
    let error = RemoteError {
        message: "denied".to_owned(),
        ..error
    };
    assert_eq!(failure_text(&error), "denied");
    // 授权已不在：不管宿主写了什么，都叫用户重来。
    let gone = RemoteError {
        code: codes::OAUTH_FLOW_NOT_FOUND.to_owned(),
        ..error
    };
    assert_eq!(failure_text(&gone), crate::i18n::t("tui:oauth.flowGone"));
}

#[test]
fn command_follows_the_host() {
    let host = |caps: Value| HostInfo::parse(&json!({"host": {"capabilities": caps}}));
    assert!(host_can_authorize(&host(json!([MCP_OAUTH]))));
    assert!(host_can_authorize(&host(json!([PLUGIN_OAUTH]))));
    assert!(!host_can_authorize(&host(json!([FORGE_OAUTH, CLI_LOGIN]))));
    assert!(!host_can_authorize(&HostInfo::default()));
    assert_eq!(command_visible("focus"), None);
    assert!(command_visible(COMMAND).is_some() && command_visible(FORGE_COMMAND).is_some());
}

#[test]
fn run_yourself_is_only_text() {
    let shown = json!({"run_yourself": {
        "program": "gh", "args": ["auth", "login"], "command_line": "gh auth login --web",
    }});
    assert_eq!(run_yourself(&shown).as_deref(), Some("gh auth login --web"));
    let bare = json!({"run_yourself": {"program": "gh", "args": ["auth", "login"]}});
    assert_eq!(run_yourself(&bare).as_deref(), Some("gh auth login"));
    assert!(run_yourself(&json!({"run_yourself": {}})).is_none());
    assert!(run_yourself(&json!({"flow_id": "f1"})).is_none());
}
