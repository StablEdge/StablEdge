//! 系统包管理器来源的 preview / commit 行为：审批卡上的命令和风险码、不签票的拒绝、经专用执行器执行、
//! 没完成授权 / 到点还在装 / 安装器失败都不登记、预览后安装器变了不执行。夹具在 [`super::tests`]，
//! 数据和纯函数的用例在 [`super::system_pkg`]，执行器的用例在 [`super::system_run`]。

use super::super::codes::LOCAL_CLI_INSTALL_FAILED;
use super::super::service;
use super::super::service_tests::MISSING;
use super::constants::{SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM};
use super::dto::{
    CliInstallCommitResponse, CliInstallPreviewRequest, CliInstallPreviewResponse, InstallDecision,
    InstallSource, NpmMode,
};
use super::effects::RunError;
use super::preview::preview;
use super::system_pkg::{
    self, ELEVATOR_EXIT_REASONS, ELEVATOR_PROGRAM, NEEDS_PASSWORD_HINT, SYSTEM_AUTH_TIMEOUT_SECS,
    SYSTEM_INSTALLERS, SYSTEM_INSTALL_TIMEOUT_SECS, SYSTEM_RISKS,
};
use super::tests::{exit, preview_code, request, Fixture};
use serde_json::json;
use std::sync::atomic::Ordering;

const ONCE: InstallDecision = InstallDecision::Once;
const PACKAGE: &str = "ripgrep";

fn system(name: &str) -> CliInstallPreviewRequest {
    request(name, InstallSource::System, PACKAGE)
}

fn failure(response: &CliInstallCommitResponse) -> (&str, &str, bool) {
    match response {
        CliInstallCommitResponse::Error {
            error_code,
            message,
            partial_install_hint,
        } => (error_code.as_str(), message.as_str(), *partial_install_hint),
        other => panic!("expected error, got {other:?}"),
    }
}

#[test]
fn source_name_on_the_wire_is_system() {
    assert_eq!(json!(InstallSource::System), json!(SOURCE_SYSTEM));
    let parsed: InstallSource = serde_json::from_value(json!(SOURCE_SYSTEM)).expect("known");
    assert_eq!(parsed, InstallSource::System);
}

/// 审批卡上显示的就是要执行的：提权程序的绝对路径，参数是安装器绝对路径、固定参数、包名；三个风险码都带。
#[test]
fn preview_shows_the_elevated_command_and_all_three_risks() {
    let fx = Fixture::new();
    let response = fx.preview(&system("rg"));
    let CliInstallPreviewResponse::Ok {
        command,
        args,
        source,
        risk,
        ..
    } = response
    else {
        panic!("{response:?}");
    };
    let (bin, known) = (fx.bin.path(), SYSTEM_INSTALLERS[0]);
    assert_eq!(command, bin.join(ELEVATOR_PROGRAM).display().to_string());
    assert_eq!(args[0], bin.join(known.program).display().to_string());
    assert_eq!(args[1..args.len() - 1], *known.args_head);
    assert_eq!(args.last().map(String::as_str), Some(PACKAGE));
    assert_eq!(source, InstallSource::System);
    assert_eq!(risk, SYSTEM_RISKS);
    assert_eq!(fx.tokens.len(), 1);
}

#[test]
fn preview_rejections_issue_no_token() {
    let fx = Fixture::new();
    // 这台机器上没有提权程序或安装器。
    let mut none = fx.env();
    none.system = None;
    let response = preview(fx.root.path(), &fx.tokens, &system("rg"), &none);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);
    let CliInstallPreviewResponse::Error { message, .. } = &response else {
        panic!("{response:?}")
    };
    assert!(message.contains("no system package manager"), "{message}");
    // 来源不在这台机器的清单里：安装器就算找得到也拒绝。
    let mut unlisted = fx.env();
    unlisted.sources = &[SOURCE_NPM, SOURCE_PIP];
    let response = preview(fx.root.path(), &fx.tokens, &system("rg"), &unlisted);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);
    // 包名只能是一个不带版本、不带通配的名字。
    for bad in ["vim nano", "-y", "vim=2:9.1", "./vim.deb", "vim*", "@tools"] {
        let response = fx.preview(&request("x", InstallSource::System, bad));
        assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED, "{bad}");
    }
    let mut npx = system("rg");
    npx.npm_mode = Some(NpmMode::Npx);
    assert_eq!(preview_code(&fx.preview(&npx)), LOCAL_CLI_INSTALL_FAILED);
    assert!(fx.tokens.is_empty());
}

#[tokio::test]
async fn approved_install_runs_elevated_and_registers_the_located_path() {
    let fx = Fixture::new();
    let token = fx.token(&system(MISSING));
    let elevator = fx.bin.path().join(ELEVATOR_PROGRAM).display().to_string();
    let effects = fx.effects(exit(0), Some(&elevator));
    let response = fx.commit(&token, &effects, ONCE).await;
    let CliInstallCommitResponse::Ok {
        installed,
        path,
        npx,
        ..
    } = response
    else {
        panic!("{response:?}")
    };
    assert_eq!((installed, npx), (true, false));
    assert_eq!(path.as_deref(), Some(elevator.as_str()));
    assert_eq!(effects.elevated.load(Ordering::SeqCst), 1);
    {
        let runs = effects.runs.lock().expect("runs");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].0, elevator);
        assert_eq!(runs[0].1.last().map(String::as_str), Some(PACKAGE));
    }
    assert!(!service::list(fx.root.path()).unwrap()[0].enabled);
}

#[tokio::test]
async fn other_sources_never_run_elevated() {
    let fx = Fixture::new();
    let token = fx.token(&request(MISSING, InstallSource::Pip, "httpie"));
    let effects = fx.effects(exit(0), None);
    fx.commit(&token, &effects, ONCE).await;
    assert_eq!(effects.ran(), 1);
    assert_eq!(effects.elevated.load(Ordering::SeqCst), 0);
}

/// 密码框被关掉、没完成授权、到点还在装、安装器自己失败：都按失败返回，不登记，不带「可能没装完」。
#[tokio::test]
async fn failures_are_reported_without_registering() {
    let fx = Fixture::new();
    let (dismissed, _) = ELEVATOR_EXIT_REASONS[0];
    let not_authorized = RunError::NotAuthorized(SYSTEM_AUTH_TIMEOUT_SECS);
    let still_running = RunError::StillRunning(SYSTEM_INSTALL_TIMEOUT_SECS);
    let cases = [
        (exit(dismissed), NEEDS_PASSWORD_HINT),
        (Err(not_authorized), NEEDS_PASSWORD_HINT),
        (Err(still_running), "not stopped"),
        (exit(100), "installer exited with code 100"),
    ];
    for (outcome, expected) in cases {
        let token = fx.token(&system(MISSING));
        let effects = fx.effects(outcome, None);
        let response = fx.commit(&token, &effects, ONCE).await;
        let (code, message, partial) = failure(&response);
        assert_eq!(
            (code, partial),
            (LOCAL_CLI_INSTALL_FAILED, false),
            "{message}"
        );
        assert!(message.contains(expected), "{message}");
        assert_eq!(effects.elevated.load(Ordering::SeqCst), 1);
        assert!(service::list(fx.root.path()).unwrap().is_empty());
    }
    // 提权程序的退出码只对这个来源有含义：别的来源照旧按安装器的退出码报。
    let token = fx.token(&request(MISSING, InstallSource::Pip, "httpie"));
    let effects = fx.effects(exit(dismissed), None);
    let response = fx.commit(&token, &effects, ONCE).await;
    let (_, message, _) = failure(&response);
    assert!(
        message.starts_with("installer exited with code"),
        "{message}"
    );
}

/// 预览后机器上的安装器换了（表里的另一个）：命令和审批卡上的不一样了，不执行。
#[tokio::test]
async fn changed_installer_since_preview_is_rejected() {
    let fx = Fixture::new();
    let token = fx.token(&system(MISSING));
    let effects = fx.effects(exit(0), None);
    let other = tempfile::tempdir().expect("other");
    for program in [ELEVATOR_PROGRAM, SYSTEM_INSTALLERS[1].program] {
        std::fs::write(other.path().join(program), b"x").expect("write");
    }
    effects.env.lock().expect("env").system = system_pkg::detect_in(&[other.path().to_path_buf()]);
    let response = fx.commit(&token, &effects, ONCE).await;
    let (code, message, _) = failure(&response);
    assert_eq!(code, LOCAL_CLI_INSTALL_FAILED);
    assert!(message.contains("changed since the preview"), "{message}");
    assert_eq!(effects.ran(), 0);
}
