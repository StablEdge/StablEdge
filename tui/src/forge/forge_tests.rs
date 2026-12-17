//! `/forge`：字面值钉死、子命令解析、挑账号、应答解析、导入失败归类、入口跟宿主能力走。
//! 这里的 App 没有连接：要调宿主的一步都拿到「未连接」。

use std::sync::mpsc;

use serde_json::{json, Value};

use super::model::Importer;
use super::*;
use crate::app::{App, Screen};
use crate::bridge::Fallback;
use crate::i18n::t;
use crate::protocol::forge::{fields, methods, values};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

fn words(line: &str) -> Vec<String> {
    line.split_whitespace().map(str::to_owned).collect()
}

fn account(key: &str, login: &str) -> Account {
    Account {
        key: key.to_owned(),
        platform: "gitlab".to_owned(),
        host: "git.example".to_owned(),
        login: login.to_owned(),
        token_mask: "glpat-****".to_owned(),
        missing_scopes: Vec::new(),
        reauth_required: false,
        cli_check_issue: false,
    }
}

#[test]
fn wire_literals_match_the_host() {
    assert_eq!(methods::ACCOUNT_LIST, "forge.account.list");
    assert_eq!(methods::ACCOUNT_REMOVE, "forge.account.remove");
    assert_eq!(methods::ONBOARD_IMPORTERS, "forge.onboard.importers");
    assert_eq!(methods::ONBOARD_CLI_IMPORT, "forge.onboard.cli_import");
    assert_eq!(methods::NAMESPACES, "forge.platform.namespaces");
    assert_eq!(methods::REPO_CREATE, "forge.platform.repo_create");
    assert_eq!(
        methods::MERGE_REQUEST_FIND,
        "forge.platform.merge_request_find"
    );
    assert_eq!(
        methods::MERGE_REQUEST_CREATE,
        "forge.platform.merge_request_create"
    );
    assert_eq!(methods::CI_STATUS, "forge.platform.ci_status");
    assert_eq!(
        (
            capabilities::ACCOUNTS,
            capabilities::PLATFORM,
            capabilities::ONBOARD
        ),
        ("forge.accounts", "forge.platform", "forge.onboard")
    );
    assert_eq!(fields::ALLOW_INSECURE_HTTP, "allow_insecure_http");
    assert_eq!(fields::REASON, "reason");
    assert_eq!(
        (
            values::CI_PENDING,
            values::CI_SUCCESS,
            values::CI_FAILURE,
            values::CI_NONE
        ),
        ("pending", "success", "failure", "none")
    );
}

#[test]
fn parses_account_and_import_subcommands() {
    assert_eq!(parse(&[]), Ok(Sub::Accounts));
    assert_eq!(parse(&words("accounts")), Ok(Sub::Accounts));
    assert_eq!(parse(&words("login")), Ok(Sub::Login(String::new())));
    assert_eq!(
        parse(&words("login git.example")),
        Ok(Sub::Login("git.example".to_owned()))
    );
    assert_eq!(parse(&words("import")), Ok(Sub::Importers));
    assert_eq!(
        parse(&words("import gitlab git.example --insecure")),
        Ok(Sub::Import {
            platform: "gitlab".to_owned(),
            host: Some("git.example".to_owned()),
            reference: false,
            insecure: true,
            confirmed: false,
        })
    );
    assert_eq!(
        parse(&words("import github --reference yes")),
        Ok(Sub::Import {
            platform: "github".to_owned(),
            host: None,
            reference: true,
            insecure: false,
            confirmed: true,
        })
    );
    assert_eq!(
        parse(&words("remove 2 yes")),
        Ok(Sub::Remove {
            which: "2".to_owned(),
            confirmed: true,
        })
    );
    assert_eq!(parse(&words("remove")), Err(USAGE_REMOVE));
    assert_eq!(parse(&words("remove 1 2")), Err(USAGE_REMOVE));
    assert_eq!(parse(&words("import gitlab --draft")), Err(USAGE_IMPORT));
    assert_eq!(parse(&words("nonsense")), Err(USAGE_ALL));
}

#[test]
fn parses_platform_subcommands() {
    assert_eq!(
        parse(&words(
            "repo demo --account 2 --namespace team --public --ssh"
        )),
        Ok(Sub::Repo {
            name: "demo".to_owned(),
            account: Some("2".to_owned()),
            namespace: Some("team".to_owned()),
            public: true,
            ssh: true,
            existing: false,
        })
    );
    assert_eq!(parse(&words("repo")), Err(USAGE_REPO));
    assert_eq!(parse(&words("repo demo --account")), Err(USAGE_REPO));
    assert_eq!(parse(&words("mr")), Ok(Sub::MrFind));
    assert_eq!(
        parse(&words("mr create Fix the login page --target main --draft")),
        Ok(Sub::MrCreate {
            title: "Fix the login page".to_owned(),
            target: Some("main".to_owned()),
            draft: true,
        })
    );
    assert_eq!(parse(&words("mr create")), Err(USAGE_MR));
    assert_eq!(parse(&words("mr list")), Err(USAGE_MR));
    assert_eq!(parse(&words("ci")), Ok(Sub::Ci { commit: None }));
    assert_eq!(
        parse(&words("ci abc1234")),
        Ok(Sub::Ci {
            commit: Some("abc1234".to_owned())
        })
    );
    assert_eq!(parse(&words("ci a b")), Err(USAGE_CI));
    assert_eq!(
        parse(&words("namespaces 1")),
        Ok(Sub::Namespaces {
            account: Some("1".to_owned())
        })
    );
}

#[test]
fn picks_by_index_key_or_unique_login() {
    let list = vec![
        account("gitlab:git.example:alice", "alice"),
        account("github:github.com:alice", "alice"),
        account("github:github.com:bob", "bob"),
    ];
    assert_eq!(
        pick(&list, "1").map(|a| a.key.as_str()),
        Some(list[0].key.as_str())
    );
    assert!(pick(&list, "0").is_none() && pick(&list, "4").is_none());
    assert_eq!(
        pick(&list, "github:github.com:alice").map(|a| a.key.as_str()),
        Some("github:github.com:alice")
    );
    assert_eq!(pick(&list, "bob").map(|a| a.login.as_str()), Some("bob"));
    assert!(pick(&list, "alice").is_none(), "重名的账号名不猜");
}

#[test]
fn parses_accounts_and_importers() {
    let reply = json!({"accounts": [
        {"key": "k1", "platform": "gitlab", "host": "git.example", "login": "alice",
         "token_mask": "glpat-****", "missing_scopes": ["api"], "reauth_required": true,
         "cli_check_issue": null},
        {"key": "k2", "platform": "github", "host": "github.com", "login": "bob",
         "token_mask": "ghp_****", "cli_check_issue": "logged_out"},
        {"platform": "github"},
    ]});
    let accounts = parse_accounts(&reply);
    assert_eq!(accounts.len(), 2, "没有 key 的项丢掉");
    assert_eq!(accounts[0].missing_scopes, vec!["api".to_owned()]);
    assert!(accounts[0].reauth_required && !accounts[0].cli_check_issue);
    assert!(!accounts[1].reauth_required && accounts[1].cli_check_issue);
    assert!(parse_accounts(&json!({})).is_empty());

    let importers = parse_importers(&json!({"importers": [
        {"platform": "gitlab", "display_name": "GitLab CLI", "program": "glab",
         "params": ["host", "allow_insecure_http"], "default_host": "gitlab.com"},
        {"display_name": "no platform"},
    ]}));
    assert_eq!(
        importers,
        vec![Importer {
            platform: "gitlab".to_owned(),
            display_name: "GitLab CLI".to_owned(),
            program: "glab".to_owned(),
            params: vec!["host".to_owned(), "allow_insecure_http".to_owned()],
            default_host: "gitlab.com".to_owned(),
        }]
    );
}

#[test]
fn import_reasons_map_to_text_keys() {
    for reason in [
        "not_installed",
        "not_logged_in",
        "tool_failed",
        "token_expiring",
    ] {
        let key = import_error_key(reason).expect(reason);
        assert!(key.starts_with("tui:forge.onboard.cliImport."), "{key}");
    }
    assert_eq!(import_error_key(""), None);
    assert_eq!(import_error_key("FORGE_AUTH_FAILED"), None);
}

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = host(capabilities);
    app
}

fn flash(app: &App) -> Option<String> {
    app.flash.as_ref().map(|(text, _)| text.clone())
}

/// 能力位是进程内的静态量：开关它的断言都放在这一条里，免得并行的测试互相踩。
#[test]
fn entry_follows_the_host_capabilities() {
    publish_available(&host(json!([capabilities::ACCOUNTS])));
    assert_eq!(command_visible(COMMAND), Some(true));
    assert_eq!(command_visible("doc"), None);

    // 有账号一族、没有平台联动：建仓只提示升级，不发请求。
    let mut app = chat_app(json!([capabilities::ACCOUNTS]));
    app.forge_command(COMMAND, "repo demo");
    assert_eq!(flash(&app), Some(t("tui:threads.needUpgrade")));
    assert!(app.transcript.blocks.is_empty());

    // 用法不对：只提示用法。
    app.forge_command(COMMAND, "remove");
    assert_eq!(flash(&app), Some(t(USAGE_REMOVE)));

    // 能力都在、没连接：拉账号列表失败，按错误收场。
    let mut app = chat_app(json!([capabilities::ACCOUNTS]));
    app.forge_command(COMMAND, "");
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(Block::Error { .. })
    ));

    // 经明文 http 导入不带确认词：只说风险，不发请求。
    let mut app = chat_app(json!([capabilities::ACCOUNTS, capabilities::ONBOARD]));
    app.forge_command(COMMAND, "import gitlab git.example --insecure");
    assert_eq!(app.transcript.blocks.len(), 1);
    assert!(matches!(app.transcript.blocks.last(), Some(Block::Warn(_))));

    publish_available(&HostInfo::parse(&json!({})));
    assert_eq!(command_visible(COMMAND), Some(false));
    let mut app = chat_app(json!([capabilities::ACCOUNTS]));
    app.forge_command(COMMAND, "");
    assert_eq!(flash(&app), Some(t("tui:threads.needUpgrade")));
}
