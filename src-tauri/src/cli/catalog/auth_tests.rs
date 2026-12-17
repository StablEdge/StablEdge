//! 登录状态与登录流程的纯逻辑：状态命令输出解析、只在变化时广播、可执行判定、设备码输出解析，
//! 以及执行环境（令牌类变量去掉、`run_env` 只给后台命令）。不跑任何真实 CLI。

use super::auth::{self, parse_status, ready, record};
use super::exec;
use super::find_cli;
use super::install::reusable;
use super::login::parse_device_start;
use super::register::{apply_binding, bound};
use super::types::{AuthStatusSpec, AuthSuccess, CliAuthState, CliAuthStatus, CliCatalogEntry};
use super::view::views;
use crate::cli::codes::LOCAL_CLI_CATALOG_LOGIN_FAILED;
use crate::cli::install::constants::{
    CLI_INSTALL_RUN_SCRIPTS_DEFAULT, PYTHON_EXE_FILE, SOURCE_NPM, SOURCE_PIP, SOURCE_WINGET,
};
use crate::cli::install::pip_env::PipEnv;
use crate::cli::install::resolve::InstallEnv;
use crate::cli::service;
use crate::cli::store;
use crate::cli::types::{CliToolEntry, CliToolStatus};
use crate::mcp::constants_launch::ENV_PATH;
use std::cell::RefCell;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

const LOGGED_IN: &str = r#"{"logged_in":true,"user_name":"Alice"}"#;

fn entry(id: &str) -> &'static CliCatalogEntry {
    find_cli(id).expect("catalog entry")
}

fn json_spec(account: Option<&str>) -> AuthStatusSpec {
    AuthStatusSpec {
        argv: vec!["auth".to_owned(), "status".to_owned()],
        success: AuthSuccess::JsonPointer {
            pointer: "/logged_in".to_owned(),
            equals: serde_json::Value::Bool(true),
        },
        account_pointer: account.map(str::to_owned),
    }
}

#[test]
fn exit_code_specs_judge_by_exit_code_without_an_account() {
    let spec = &entry("glab").auth_status;
    assert_eq!(
        parse_status(spec, 0, "Logged in to gitlab.com as alice"),
        (CliAuthState::LoggedIn, None)
    );
    assert_eq!(parse_status(spec, 1, ""), (CliAuthState::LoggedOut, None));
}

#[test]
fn json_specs_read_the_pointer_and_the_account_label() {
    let spec = json_spec(Some("/user_name"));
    let alice = Some("Alice".to_owned());
    assert_eq!(
        parse_status(&spec, 0, LOGGED_IN),
        (CliAuthState::LoggedIn, alice)
    );
    assert_eq!(
        parse_status(&spec, 1, r#"{"logged_in":false}"#),
        (CliAuthState::LoggedOut, None)
    );
    assert_eq!(
        parse_status(&spec, 0, r#"{"other":1}"#),
        (CliAuthState::LoggedOut, None)
    );
    assert_eq!(
        parse_status(&spec, 0, "panic: oops"),
        (CliAuthState::Unknown, None)
    );
    let quiet = json_spec(None);
    assert_eq!(
        parse_status(&quiet, 0, LOGGED_IN),
        (CliAuthState::LoggedIn, None)
    );
    let long = format!(r#"{{"logged_in":true,"user_name":"{}"}}"#, "x".repeat(500));
    let (_, label) = parse_status(&spec, 0, &long);
    let max = super::constants::ACCOUNT_LABEL_MAX_CHARS;
    assert_eq!(label.map(|text| text.chars().count()), Some(max));
}

#[test]
fn record_emits_only_when_state_or_account_changes() {
    let id = "auth-test-record";
    let emitted = RefCell::new(Vec::new());
    let emit = |status: CliAuthStatus| emitted.borrow_mut().push(status);
    record(auth::status(id, CliAuthState::LoggedOut, None), emit);
    record(auth::status(id, CliAuthState::LoggedOut, None), emit);
    record(
        auth::status(id, CliAuthState::LoggedIn, Some("a".to_owned())),
        emit,
    );
    record(
        auth::status(id, CliAuthState::LoggedIn, Some("b".to_owned())),
        emit,
    );
    let states: Vec<_> = emitted
        .borrow()
        .iter()
        .map(|s| (s.state, s.account_label.clone()))
        .collect();
    assert_eq!(
        states.len(),
        3,
        "the repeated logged_out is not re-emitted: {states:?}"
    );
    assert_eq!(
        auth::current(id).map(|s| s.state),
        Some(CliAuthState::LoggedIn)
    );
}

#[test]
fn only_one_login_per_entry_at_a_time() {
    let id = "auth-test-login";
    assert!(auth::begin_login(id));
    assert!(!auth::begin_login(id));
    auth::end_login(id);
    assert!(auth::begin_login(id));
    auth::end_login(id);
}

fn installed(name: &str, path: &Path, version: &str) -> CliToolEntry {
    CliToolEntry {
        path: Some(path.display().to_string()),
        version: Some(version.to_owned()),
        status: CliToolStatus::Installed,
        ..service::blank_for_tests(name)
    }
}

#[test]
fn ready_needs_a_registered_installed_supported_cli() {
    let root = tempfile::tempdir().expect("root");
    let glab = entry("glab");
    assert_eq!(
        ready(root.path(), glab).expect("load"),
        Err(CliAuthState::NotInstalled)
    );
    let exe = root.path().join("glab.exe");
    std::fs::write(&exe, b"x").expect("exe");
    let mut entries = vec![installed("glab", &exe, "glab version 1.56.0")];
    store::save(root.path(), &mut entries).expect("save");
    assert_eq!(
        ready(root.path(), glab).expect("load"),
        Err(CliAuthState::UnsupportedVersion)
    );
    let mut entries = vec![installed("glab", &exe, "glab version 1.57.0 (2025-01-01)")];
    store::save(root.path(), &mut entries).expect("save");
    let path = ready(root.path(), glab).expect("load").expect("ready");
    assert_eq!(path, exe);
}

#[test]
fn device_start_output_yields_an_https_url_and_a_code() {
    let ok = r#"{"verification_url":"https://open.feishu.cn/x","device_code":"dc-1"}"#;
    let parsed = parse_device_start(0, ok, "/verification_url", "/device_code").expect("ok");
    assert_eq!(
        parsed,
        ("https://open.feishu.cn/x".to_owned(), "dc-1".to_owned())
    );
    let http = r#"{"verification_url":"http://evil/x","device_code":"dc-1"}"#;
    let no_code = r#"{"verification_url":"https://open.feishu.cn/x"}"#;
    for (exit, out) in [(0, http), (0, no_code), (0, "not json"), (2, ok)] {
        let error =
            parse_device_start(exit, out, "/verification_url", "/device_code").expect_err(out);
        assert_eq!(error.code, Some(LOCAL_CLI_CATALOG_LOGIN_FAILED));
        assert!(
            !error.message.contains("dc-1"),
            "the device code never reaches messages"
        );
    }
}

fn env_of<'a>(cmd: &'a tokio::process::Command, key: &str) -> Option<Option<&'a OsStr>> {
    cmd.as_std()
        .get_envs()
        .find(|(name, _)| *name == OsStr::new(key))
        .map(|(_, value)| value)
}

#[test]
fn background_commands_drop_token_variables_and_add_run_env() {
    let glab = entry("glab");
    let cmd = exec::command(
        Path::new("glab"),
        &glab.auth_status.argv,
        glab,
        Some("C:\\bin"),
    );
    for name in &glab.clear_env {
        assert_eq!(env_of(&cmd, name), Some(None), "{name} is removed");
    }
    for (name, value) in &glab.run_env {
        assert_eq!(env_of(&cmd, name), Some(Some(OsStr::new(value))));
    }
    assert_eq!(env_of(&cmd, ENV_PATH), Some(Some(OsStr::new("C:\\bin"))));
    assert_ne!(
        cmd.as_std().get_current_dir(),
        std::env::current_dir().ok().as_deref()
    );

    let mut terminal = tokio::process::Command::new("glab");
    exec::apply_env(&mut terminal, glab, None, false);
    for name in glab.run_env.keys() {
        assert_eq!(
            env_of(&terminal, name),
            None,
            "visible logins keep prompts on"
        );
    }
    assert_eq!(env_of(&terminal, "GITLAB_TOKEN"), Some(None));
}

#[test]
fn poll_args_substitute_the_device_code() {
    let poll = ["auth", "login", "--device-code", "{device_code}"].map(str::to_owned);
    assert_eq!(
        exec::poll_args(&poll, "dc-9"),
        ["auth", "login", "--device-code", "dc-9"]
    );
}

#[test]
fn binding_prefers_catalog_id_and_fills_an_empty_summary() {
    let glab = entry("glab");
    let mut other = service::blank_for_tests("my-gitlab");
    other.catalog_id = Some(glab.id.clone());
    let same_name = service::blank_for_tests("glab");
    let entries = vec![same_name, other];
    assert_eq!(
        bound(&entries, glab).map(|tool| tool.name.as_str()),
        Some("my-gitlab")
    );

    let mut tool = service::blank_for_tests("glab");
    apply_binding(&mut tool, glab, true);
    assert_eq!(
        (tool.catalog_id.as_deref(), tool.enabled),
        (Some("glab"), true)
    );
    assert_eq!(tool.summary, glab.preset_summary);
    tool.summary = "我的 GitLab".to_owned();
    apply_binding(&mut tool, glab, false);
    assert_eq!(
        (tool.summary.as_str(), tool.enabled),
        ("我的 GitLab", false)
    );

    let shown = views(super::all(), &entries);
    let glab_view = shown.iter().find(|view| view.id == "glab").expect("view");
    assert_eq!(glab_view.registered_name.as_deref(), Some("my-gitlab"));
    let linear = shown
        .iter()
        .find(|view| view.id == "linear-mcp")
        .expect("linear");
    assert_eq!(linear.registered_name, None);
    assert!(linear.url.is_some() && linear.bin.is_none());
}

#[test]
fn an_installed_supported_cli_is_reused_instead_of_reinstalled() {
    let glab = entry("glab");
    let env = InstallEnv {
        sources: &[SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP],
        path_var: None,
        pathext: None,
        local_app_data: None,
        bundled_python_dir: None,
        pip: PipEnv::UserSite {
            python_file: PYTHON_EXE_FILE,
        },
        npm_prefix: PathBuf::from("C:\\data\\npm-global"),
        resource_dir: None,
        run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
        system: None,
    };
    let exe = Path::new("C:\\tools\\glab.exe");
    assert!(reusable(&installed("glab", exe, "glab 1.57.0"), glab, &env));
    assert!(!reusable(
        &installed("glab", exe, "glab 1.50.0"),
        glab,
        &env
    ));
    let missing = CliToolEntry {
        status: CliToolStatus::NotFound,
        ..installed("glab", exe, "glab 1.57.0")
    };
    assert!(!reusable(&missing, glab, &env));
}
