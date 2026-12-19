//! preview 的行为：模板与风险、注入开关、拒绝不签票。夹具在 [`super::tests`]。

use super::super::codes::{LOCAL_CLI_INSTALL_FAILED, LOCAL_CLI_INSTALL_UNATTENDED_DENIED};
use super::constants::{RunScripts, RISK_RUNS_INSTALL_SCRIPTS, SOURCE_NPM, SOURCE_PIP};
use super::dto::{CliInstallPreviewResponse, InstallSource, NpmMode};
use super::preview::preview;
use super::tests::{preview_code, request, unattended, Fixture};
use std::path::Path;

#[test]
fn npm_global_preview_shows_absolute_program_args_and_risk() {
    let fx = Fixture::new();
    let response = fx.preview(&request("tsc", InstallSource::Npm, "typescript"));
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
    assert!(Path::new(&command).is_absolute(), "{command}");
    assert_eq!(super::resolve::program_stem(Path::new(&command)), "npm");
    assert_eq!(args.last().map(String::as_str), Some("typescript"));
    assert_eq!(source, InstallSource::Npm);
    assert_eq!(risk, vec![RISK_RUNS_INSTALL_SCRIPTS.to_owned()]);
    assert_eq!(fx.tokens.len(), 1);
}

#[test]
fn run_scripts_switch_is_injected_through_the_env() {
    let fx = Fixture::new();
    let mut env = fx.env();
    env.run_scripts = RunScripts {
        npm_global: false,
        pip: false,
    };
    let pip = request("http", InstallSource::Pip, "httpie");
    let response = preview(fx.root.path(), &fx.tokens, &pip, &env);
    let CliInstallPreviewResponse::Ok { args, risk, .. } = response else {
        panic!("{response:?}")
    };
    assert!(risk.is_empty());
    assert!(args.contains(&"--only-binary=:all:".to_owned()));
}

#[test]
fn preview_rejections_issue_no_token() {
    let fx = Fixture::new();
    let gh = request("gh", InstallSource::Winget, "GitHub.cli");
    // 来源不在这台机器的清单里：安装器就算找得到也拒绝；清单里的来源不受影响。
    let mut no_winget = fx.env();
    no_winget.sources = &[SOURCE_NPM, SOURCE_PIP];
    let response = preview(fx.root.path(), &fx.tokens, &gh, &no_winget);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);
    let CliInstallPreviewResponse::Error { message, .. } = &response else {
        panic!("{response:?}")
    };
    assert!(message.contains("`winget`"), "{message}");
    let mut none = fx.env();
    none.sources = &[];
    let tsc = request("tsc", InstallSource::Npm, "typescript");
    let response = preview(fx.root.path(), &fx.tokens, &tsc, &none);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);

    let mut bad_mode = request("http", InstallSource::Pip, "httpie");
    bad_mode.npm_mode = Some(NpmMode::Global);
    assert_eq!(
        preview_code(&fx.preview(&bad_mode)),
        LOCAL_CLI_INSTALL_FAILED
    );

    let mut away = gh.clone();
    away.unattended = unattended();
    let code = preview_code(&fx.preview(&away)).to_owned();
    assert_eq!(code, LOCAL_CLI_INSTALL_UNATTENDED_DENIED);

    let mut no_npm = fx.env();
    no_npm.path_var = Some(String::new());
    let response = preview(fx.root.path(), &fx.tokens, &tsc, &no_npm);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);

    let repo = request("x", InstallSource::Npm, "user/repo");
    assert_eq!(preview_code(&fx.preview(&repo)), LOCAL_CLI_INSTALL_FAILED);
    let bad_name = request("bad name", InstallSource::Pip, "httpie");
    assert_eq!(
        preview_code(&fx.preview(&bad_name)),
        LOCAL_CLI_INSTALL_FAILED
    );
    assert!(fx.tokens.is_empty());
}
