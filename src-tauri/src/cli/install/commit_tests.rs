//! commit 的行为：登记停用条目、找不到路径、npx 只登记、同名三条规则、拒绝、无人值守兜底、
//! 超时提示、安装锁、计划复核、票据过期、旧位置条目重新安装后改登记。夹具在 [`super::tests`]。

use super::super::codes::{
    LOCAL_CLI_INSTALL_DENIED, LOCAL_CLI_INSTALL_FAILED, LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
    LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
};
use super::super::service;
use super::super::service_tests::{input, Recorder, MISSING};
use super::super::types::CliToolSource;
use super::constants::{RISK_EXISTING_ENTRY_KEPT, RISK_RUNS_INSTALL_SCRIPTS, WINGET_OK_EXIT_CODES};
use super::dto::{
    CliInstallCommitResponse, CliInstallPreviewResponse, InstallDecision, InstallSource,
};
use super::effects::RunError;
use super::preview::preview;
use super::tests::{commit_request, exit, npx_request, preview_code, request, unattended, Fixture};
use crate::mcp::install::constants::INSTALL_TOKEN_TTL;
use crate::runtime_bin::{npm_global_bin_dir, DIR_NODE};
use std::time::Instant;

const ONCE: InstallDecision = InstallDecision::Once;

fn error_code(response: &CliInstallCommitResponse) -> (&str, bool) {
    match response {
        CliInstallCommitResponse::Error {
            error_code,
            partial_install_hint,
            ..
        } => (error_code.as_str(), *partial_install_hint),
        other => panic!("expected error, got {other:?}"),
    }
}

fn pip(name: &str) -> super::dto::CliInstallPreviewRequest {
    request(name, InstallSource::Pip, "httpie")
}

#[tokio::test]
async fn approved_install_registers_a_disabled_entry_with_the_located_path() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let located = fx.bin.path().join("python.exe").display().to_string();
    let effects = fx.effects(exit(0), Some(&located));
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
    assert_eq!(path.as_deref(), Some(located.as_str()));
    assert_eq!(effects.ran(), 1);
    let entry = service::list(fx.root.path()).unwrap().remove(0);
    assert_eq!(
        (entry.enabled, entry.source),
        (false, CliToolSource::Manual)
    );
}

#[tokio::test]
async fn not_located_install_is_registered_without_a_path() {
    let fx = Fixture::new();
    let token = fx.token(&request(MISSING, InstallSource::Winget, "GitHub.cli"));
    let effects = fx.effects(exit(WINGET_OK_EXIT_CODES[0]), None);
    let response = fx.commit(&token, &effects, ONCE).await;
    let CliInstallCommitResponse::Ok {
        installed, path, ..
    } = response
    else {
        panic!("{response:?}")
    };
    assert_eq!((installed, path), (true, None));
    assert!(!service::list(fx.root.path()).unwrap()[0].enabled);
}

#[tokio::test]
async fn npx_mode_registers_an_npx_entry_without_running_anything() {
    let fx = Fixture::new();
    let token = fx.token(&npx_request(MISSING, "cowsay@1.6.0"));
    let effects = fx.effects(exit(0), None);
    let response = fx.commit(&token, &effects, ONCE).await;
    let CliInstallCommitResponse::Ok { installed, npx, .. } = response else {
        panic!("{response:?}")
    };
    assert_eq!((installed, npx), (false, true));
    assert_eq!(effects.ran(), 0);
    let entry = service::list(fx.root.path()).unwrap().remove(0);
    assert_eq!(entry.npx_spec.as_deref(), Some("cowsay@1.6.0"));
    assert!(!entry.enabled);
}

/// 同名 ①：本机路径条目、path 为空 → 不提示；装好后只重新检测，enabled 保持原样。
#[tokio::test]
async fn existing_pathless_entry_is_redetected_and_keeps_enabled() {
    let fx = Fixture::new();
    let rec = Recorder::default();
    service::add(fx.root.path(), input(MISSING), &rec.notify())
        .await
        .unwrap();
    let response = fx.preview(&pip(MISSING));
    let CliInstallPreviewResponse::Ok {
        preview_token,
        risk,
        ..
    } = response
    else {
        panic!("{response:?}")
    };
    assert!(!risk.contains(&RISK_EXISTING_ENTRY_KEPT.to_owned()));
    let effects = fx.effects(exit(0), Some("C:\\ignored.exe"));
    let response = fx.commit(&preview_token, &effects, ONCE).await;
    assert!(
        matches!(
            response,
            CliInstallCommitResponse::Ok {
                installed: true,
                ..
            }
        ),
        "{response:?}"
    );
    let entry = service::list(fx.root.path()).unwrap().remove(0);
    assert_eq!((entry.enabled, entry.path), (true, None));
    assert_eq!(entry.source, CliToolSource::Manual);
}

/// 同名 ②：已有条目带 path → 放行但提示；装好后不改来源也不改 path。
#[tokio::test]
async fn existing_entry_with_path_is_kept_and_flagged() {
    let fx = Fixture::new();
    let rec = Recorder::default();
    let pinned = fx.bin.path().join("python.exe").display().to_string();
    let mut pinned_input = input(MISSING);
    pinned_input.path = Some(pinned.clone());
    service::add(fx.root.path(), pinned_input, &rec.notify())
        .await
        .unwrap();
    let response = fx.preview(&pip(MISSING));
    let CliInstallPreviewResponse::Ok {
        preview_token,
        risk,
        ..
    } = response
    else {
        panic!("{response:?}")
    };
    let expected = [RISK_RUNS_INSTALL_SCRIPTS, RISK_EXISTING_ENTRY_KEPT].map(String::from);
    assert_eq!(risk, expected.to_vec());
    let effects = fx.effects(exit(0), Some("C:\\elsewhere.exe"));
    fx.commit(&preview_token, &effects, ONCE).await;
    let entry = service::list(fx.root.path()).unwrap().remove(0);
    assert_eq!(entry.path.as_deref(), Some(pinned.as_str()));
    assert_eq!(entry.source, CliToolSource::Manual);
}

/// 同名 ④：已有条目登记在内置 node 里（旧位置）→ 不提示保留；装好后改登记到新位置，enabled 不变。
#[tokio::test]
async fn existing_entry_in_the_bundled_runtime_moves_to_the_new_location() {
    let fx = Fixture::new();
    let res = tempfile::tempdir().unwrap();
    let mut legacy = input(MISSING);
    legacy.path = Some(
        res.path()
            .join(DIR_NODE)
            .join("tsc.cmd")
            .display()
            .to_string(),
    );
    let rec = Recorder::default();
    service::add(fx.root.path(), legacy, &rec.notify())
        .await
        .unwrap();
    let mut env = fx.env();
    env.resource_dir = Some(res.path().to_path_buf());
    let tsc = request(MISSING, InstallSource::Npm, "typescript");
    let response = preview(fx.root.path(), &fx.tokens, &tsc, &env);
    let CliInstallPreviewResponse::Ok {
        preview_token,
        risk,
        ..
    } = response
    else {
        panic!("{response:?}")
    };
    assert_eq!(risk, vec![RISK_RUNS_INSTALL_SCRIPTS.to_owned()]);
    let located = npm_global_bin_dir(fx.root.path()).join("tsc.cmd");
    let located = located.display().to_string();
    let effects = fx.effects(exit(0), Some(located.as_str()));
    *effects.env.lock().unwrap() = env;
    fx.commit(&preview_token, &effects, ONCE).await;
    let entry = service::list(fx.root.path()).unwrap().remove(0);
    assert_eq!(entry.path.as_deref(), Some(located.as_str()));
    assert!(entry.enabled);
}

/// 同名 ③：npx 方式遇到同名条目 → 预览直接失败，不签票。
#[tokio::test]
async fn npx_mode_with_an_existing_entry_fails_without_a_token() {
    let fx = Fixture::new();
    let rec = Recorder::default();
    service::add(fx.root.path(), input(MISSING), &rec.notify())
        .await
        .unwrap();
    let response = fx.preview(&npx_request(MISSING, "cowsay@1.6.0"));
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);
    assert!(fx.tokens.is_empty());
}

#[tokio::test]
async fn deny_burns_the_token_without_running() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let effects = fx.effects(exit(0), None);
    let response = fx.commit(&token, &effects, InstallDecision::Deny).await;
    assert_eq!(error_code(&response), (LOCAL_CLI_INSTALL_DENIED, false));
    assert_eq!(effects.ran(), 0);
    let again = fx.commit(&token, &effects, ONCE).await;
    assert_eq!(error_code(&again).0, LOCAL_CLI_INSTALL_TOKEN_EXPIRED);
}

/// 无人值守兜底：不兑现票据、不执行。
#[tokio::test]
async fn unattended_commit_is_denied_and_keeps_the_token() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let effects = fx.effects(exit(0), None);
    let request = commit_request(&token, ONCE, unattended());
    let response = fx.commit_with(&request, &effects, Instant::now()).await;
    assert_eq!(error_code(&response).0, LOCAL_CLI_INSTALL_UNATTENDED_DENIED);
    assert!(fx.tokens.contains(&token));
    assert_eq!(effects.ran(), 0);
}

/// 取消提示 (a)：宿主超时回收安装器 → 结果带 `partial_install_hint`，不登记；普通失败不带。
#[tokio::test]
async fn timeout_sets_the_partial_install_hint() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let effects = fx.effects(Err(RunError::Timeout(600)), None);
    let response = fx.commit(&token, &effects, ONCE).await;
    assert_eq!(error_code(&response), (LOCAL_CLI_INSTALL_FAILED, true));
    assert!(service::list(fx.root.path()).unwrap().is_empty());
    let token = fx.token(&pip(MISSING));
    let failed = fx.commit(&token, &fx.effects(exit(1), None), ONCE).await;
    assert_eq!(error_code(&failed), (LOCAL_CLI_INSTALL_FAILED, false));
}

#[tokio::test]
async fn busy_install_lock_fails_immediately() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let effects = fx.effects(exit(0), None);
    let _held = effects.lock.lock().await;
    let response = fx.commit(&token, &effects, ONCE).await;
    assert_eq!(error_code(&response).0, LOCAL_CLI_INSTALL_FAILED);
    assert_eq!(effects.ran(), 0);
}

#[tokio::test]
async fn changed_installer_since_preview_is_rejected() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let other = tempfile::tempdir().expect("other");
    std::fs::write(other.path().join("python.exe"), b"x").expect("python");
    let effects = fx.effects(exit(0), None);
    effects.env.lock().unwrap().path_var = Some(other.path().display().to_string());
    let response = fx.commit(&token, &effects, ONCE).await;
    assert_eq!(error_code(&response).0, LOCAL_CLI_INSTALL_FAILED);
    assert_eq!(effects.ran(), 0);
}

#[tokio::test]
async fn expired_token_is_reported() {
    let fx = Fixture::new();
    let token = fx.token(&pip(MISSING));
    let effects = fx.effects(exit(0), None);
    let request = commit_request(&token, ONCE, None);
    let later = Instant::now() + INSTALL_TOKEN_TTL;
    let response = fx.commit_with(&request, &effects, later).await;
    assert_eq!(error_code(&response).0, LOCAL_CLI_INSTALL_TOKEN_EXPIRED);
}
