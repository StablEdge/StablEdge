//! 从 GitLab CLI 导入的判据测试（Q-150）：`glab_import` 由图形版导入命令与终端桥
//! （`forge.onboard.cli_import`）共用，两种宿主都编（从 `tests_cli_import` 原样移来）。不起子进程，只测交给 glab 的参数和对它输出的判定。

use super::cli::CliRunError;
use super::codes;
use super::glab_import::{is_oauth_login, oauth_args, token_args, value_from_output};
use super::tests::{assert_no_token, TOKEN};
use super::tests_onboard::{cli_host, out};

#[test]
fn glab_args_are_fixed_and_scoped_to_the_host() {
    let host = cli_host("gitlab.corp.example");
    assert_eq!(
        oauth_args(&host),
        vec![
            "config",
            "get",
            "is_oauth2",
            "--host",
            "gitlab.corp.example"
        ]
    );
    assert_eq!(
        token_args(&host),
        vec!["config", "get", "token", "--host", "gitlab.corp.example"]
    );
}

#[test]
fn glab_output_maps_to_value_or_specific_codes() {
    assert_eq!(
        value_from_output(out(true, "glpat-abc\n", "")).unwrap(),
        "glpat-abc"
    );
    // 键没有值时 glab 什么都不打印：这里不报错，由调用方按「没有登录」处理。
    assert_eq!(value_from_output(out(true, "", "")).unwrap(), "");
    let cases = [
        (Err(CliRunError::NotFound), codes::GLAB_NOT_INSTALLED),
        (Err(CliRunError::Timeout), codes::GLAB_FAILED),
        (Err(CliRunError::Io), codes::GLAB_FAILED),
        (out(false, "", "unknown flag: --host"), codes::GLAB_FAILED),
        (out(false, "", "boom"), codes::GLAB_FAILED),
    ];
    for (outcome, code) in cases {
        assert_eq!(value_from_output(outcome).unwrap_err().code, code);
    }
    assert!(
        value_from_output(Err(CliRunError::Timeout))
            .unwrap_err()
            .retryable
    );
    let err = value_from_output(out(false, TOKEN, "secret-stderr")).unwrap_err();
    assert_no_token(&err.message);
    assert!(!err.message.contains("secret-stderr"));
}

#[test]
fn glab_browser_login_is_recognized() {
    assert!(is_oauth_login("true"));
    assert!(is_oauth_login("True"));
    for personal_token in ["", "false", "0", "truthy"] {
        assert!(!is_oauth_login(personal_token), "{personal_token}");
    }
}
