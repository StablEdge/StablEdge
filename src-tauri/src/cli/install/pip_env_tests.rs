//! pip 装进应用自有环境（[`PipEnv::AppEnv`]）的行为：预览用环境里的解释器且不带 `--user`、执行前先建环境、
//! 建环境失败就不跑安装器、应用自带的 Python 找不到时拒绝、安装后先看环境自己的目录。
//! 落点是注入的，这些用例在任何系统上都跑同一条路径。夹具在 [`super::tests`]。

use super::super::codes::LOCAL_CLI_INSTALL_FAILED;
use super::super::service_tests::MISSING;
use super::commit::PREPARE_FAILED_PREFIX;
use super::constants::{PIP_USER_FLAG, PYTHON_EXE_FILE};
use super::dto::{
    CliInstallCommitResponse, CliInstallPreviewResponse, InstallDecision, InstallSource,
};
use super::package::InstallMode;
use super::pip_env::{own_dir, prepare_steps, py_env_dir, py_env_python, PipEnv};
use super::platform::{PipTarget, DIR_PY_CLI, PY_ENV_CREATE_ARGS};
use super::preview::preview;
use super::resolve::InstallEnv;
use super::tests::{exit, preview_code, request, FakeEffects, Fixture};
use crate::state::paths::RUNTIME;
use std::path::{Path, PathBuf};

const ONCE: InstallDecision = InstallDecision::Once;
const PACKAGE: &str = "httpie";

/// 夹具环境改成「pip 装进应用自有环境」：自带 Python 用夹具里那个假解释器，环境目录在用户目录下。
fn app_env(fx: &Fixture) -> (InstallEnv, PathBuf, PathBuf) {
    let base = fx.bin.path().join(PYTHON_EXE_FILE);
    let dir = py_env_dir(fx.root.path());
    let mut env = fx.env();
    env.pip = PipEnv::AppEnv {
        base_python: base.clone(),
        dir: dir.clone(),
    };
    (env, base, dir)
}

fn pip_request(name: &str) -> super::dto::CliInstallPreviewRequest {
    request(name, InstallSource::Pip, PACKAGE)
}

fn previewed(fx: &Fixture, env: &InstallEnv) -> (String, String, Vec<String>) {
    match preview(fx.root.path(), &fx.tokens, &pip_request(MISSING), env) {
        CliInstallPreviewResponse::Ok {
            preview_token,
            command,
            args,
            ..
        } => (preview_token, command, args),
        other => panic!("preview failed: {other:?}"),
    }
}

fn effects_with(fx: &Fixture, env: InstallEnv, code: i32, located: Option<&str>) -> FakeEffects {
    let effects = fx.effects(exit(code), located);
    *effects.env.lock().expect("env") = env;
    effects
}

#[test]
fn env_dir_is_under_the_user_runtime_dir() {
    let root = Path::new("data");
    let dir = py_env_dir(root);
    assert_eq!(dir.file_name().and_then(|n| n.to_str()), Some(DIR_PY_CLI));
    assert_eq!(dir.parent(), Some(root.join(RUNTIME).as_path()));
    assert!(py_env_python(&dir).starts_with(&dir));
}

#[test]
fn preview_uses_the_env_interpreter_without_the_user_flag() {
    let fx = Fixture::new();
    let (env, _, dir) = app_env(&fx);
    let (_, command, args) = previewed(&fx, &env);
    assert_eq!(PathBuf::from(command), py_env_python(&dir));
    assert!(!args.contains(&PIP_USER_FLAG.to_owned()), "{args:?}");
    assert_eq!(args.last().map(String::as_str), Some(PACKAGE));
    // 预览不建环境：环境目录这时还不存在。
    assert!(!dir.exists());
}

#[test]
fn missing_bundled_python_is_rejected_without_a_token() {
    let fx = Fixture::new();
    let (mut env, _, dir) = app_env(&fx);
    env.pip = PipEnv::AppEnv {
        base_python: fx.bin.path().join("no-such-python"),
        dir,
    };
    let response = preview(fx.root.path(), &fx.tokens, &pip_request(MISSING), &env);
    assert_eq!(preview_code(&response), LOCAL_CLI_INSTALL_FAILED);
    assert!(fx.tokens.is_empty());
}

#[test]
fn only_pip_into_the_app_env_has_a_prepare_step() {
    let fx = Fixture::new();
    let (env, base, dir) = app_env(&fx);
    let steps = prepare_steps(InstallMode::Pip, &env.pip);
    let mut expected: Vec<String> = PY_ENV_CREATE_ARGS
        .iter()
        .map(|arg| (*arg).to_owned())
        .collect();
    expected.push(dir.display().to_string());
    assert_eq!(steps, vec![(base, expected)]);
    for mode in [
        InstallMode::NpmGlobal,
        InstallMode::Npx,
        InstallMode::Winget,
    ] {
        assert!(prepare_steps(mode, &env.pip).is_empty(), "{mode:?}");
    }
    assert!(prepare_steps(InstallMode::Pip, &fx.env().pip).is_empty());
}

#[tokio::test]
async fn commit_builds_the_env_before_running_pip() {
    let fx = Fixture::new();
    let (env, base, dir) = app_env(&fx);
    let (token, command, args) = previewed(&fx, &env);
    // 登记时会检测这个路径，用夹具里真实存在的文件。
    let located = base.display().to_string();
    let effects = effects_with(&fx, env, 0, Some(&located));
    let response = fx.commit(&token, &effects, ONCE).await;
    let CliInstallCommitResponse::Ok {
        installed, path, ..
    } = response
    else {
        panic!("{response:?}")
    };
    assert!(installed);
    assert_eq!(path.as_deref(), Some(located.as_str()));
    let runs = effects.runs.lock().expect("runs").clone();
    assert_eq!(runs.len(), 2, "{runs:?}");
    assert_eq!(runs[0].0, base.display().to_string());
    let env_dir = dir.display().to_string();
    assert_eq!(runs[0].1.last(), Some(&env_dir));
    assert_eq!(runs[1], (command, args));
}

#[tokio::test]
async fn failed_env_setup_stops_before_the_installer() {
    let fx = Fixture::new();
    let (env, base, _) = app_env(&fx);
    let (token, _, _) = previewed(&fx, &env);
    let effects = effects_with(&fx, env, 1, None);
    let response = fx.commit(&token, &effects, ONCE).await;
    let CliInstallCommitResponse::Error {
        error_code,
        message,
        ..
    } = response
    else {
        panic!("{response:?}")
    };
    assert_eq!(error_code, LOCAL_CLI_INSTALL_FAILED);
    assert!(message.starts_with(PREPARE_FAILED_PREFIX), "{message}");
    let runs = effects.runs.lock().expect("runs").clone();
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert_eq!(runs[0].0, base.display().to_string());
}

/// 自己的落点：npm 全局是应用 prefix；pip 装进应用自有环境时是解释器所在的目录；其余没有。
#[test]
fn own_dir_is_known_for_npm_global_and_the_app_env_only() {
    let npm_bin = Path::new("npm-global-bin");
    let python = Path::new("py-cli").join("bin").join("python");
    let own = |mode, pip| own_dir(mode, &python, npm_bin, pip);
    let in_prefix = Some(npm_bin.to_path_buf());
    let in_env = python.parent().map(Path::to_path_buf);
    assert_eq!(own(InstallMode::NpmGlobal, PipTarget::UserSite), in_prefix);
    assert_eq!(own(InstallMode::Pip, PipTarget::AppEnv), in_env);
    assert_eq!(own(InstallMode::Pip, PipTarget::UserSite), None);
    assert_eq!(own(InstallMode::Winget, PipTarget::AppEnv), None);
    assert_eq!(own(InstallMode::Npx, PipTarget::AppEnv), None);
}
