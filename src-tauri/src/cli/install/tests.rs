//! preview 的行为（模板与风险、注入开关、拒绝不签票）与测试夹具。
//! 副作用全部经 [`FakeEffects`] 注入：不跑真实安装器、不依赖本机装了什么。commit 的行为在
//! [`super::commit_tests`]，npm prefix 与 pip 解释器选择在 [`super::resolve_tests`]。

use super::super::codes::{LOCAL_CLI_INSTALL_FAILED, LOCAL_CLI_INSTALL_UNATTENDED_DENIED};
use super::super::service_tests::Recorder;
use super::commit::commit;
use super::constants::{RunScripts, CLI_INSTALL_RUN_SCRIPTS_DEFAULT, RISK_RUNS_INSTALL_SCRIPTS};
use super::dto::{
    CliInstallApproval, CliInstallCommitRequest, CliInstallCommitResponse,
    CliInstallPreviewRequest, CliInstallPreviewResponse, InstallDecision, InstallSource, NpmMode,
};
use super::effects::{Effects, RunError, RunOutput};
use super::package::InstallMode;
use super::preview::preview;
use super::resolve::InstallEnv;
use super::token::CliInstallTokenStore;
use crate::mcp::gateway_types::Unattended;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

const THREAD: &str = "t1";

pub(super) struct FakeEffects {
    pub(super) env: Mutex<InstallEnv>,
    outcome: Result<RunOutput, RunError>,
    located: Option<String>,
    pub(super) runs: Mutex<Vec<(String, Vec<String>)>>,
    pub(super) lock: tokio::sync::Mutex<()>,
}

impl Effects for FakeEffects {
    fn env(&self) -> InstallEnv {
        self.env.lock().expect("env").clone()
    }
    fn install_lock(&self) -> &tokio::sync::Mutex<()> {
        &self.lock
    }
    async fn run(&self, program: &Path, args: &[String]) -> Result<RunOutput, RunError> {
        let call = (program.display().to_string(), args.to_vec());
        self.runs.lock().expect("runs").push(call);
        self.outcome.clone()
    }
    async fn locate(&self, _name: &str, _mode: InstallMode, _program: &Path) -> Option<String> {
        self.located.clone()
    }
}

impl FakeEffects {
    pub(super) fn ran(&self) -> usize {
        self.runs.lock().expect("runs").len()
    }
}

pub(super) fn exit(code: i32) -> Result<RunOutput, RunError> {
    Ok(RunOutput {
        exit_code: code,
        stdout: String::new(),
        stderr: "boom".into(),
    })
}

/// 一个装着假安装器的目录，外加一个空的用户目录。
pub(super) struct Fixture {
    pub(super) bin: tempfile::TempDir,
    pub(super) root: tempfile::TempDir,
    pub(super) tokens: CliInstallTokenStore,
}

fn touch(dir: &Path, stem: &str, ext: &str) {
    let file = if cfg!(windows) {
        format!("{stem}.{ext}")
    } else {
        stem.to_owned()
    };
    std::fs::write(dir.join(file), b"x").expect("write");
}

impl Fixture {
    pub(super) fn new() -> Self {
        let bin = tempfile::tempdir().expect("bin");
        touch(bin.path(), "npm", "cmd");
        touch(bin.path(), "npx", "cmd");
        touch(bin.path(), "winget", "exe");
        std::fs::write(bin.path().join("python.exe"), b"x").expect("python");
        Self {
            bin,
            root: tempfile::tempdir().expect("root"),
            tokens: CliInstallTokenStore::new(),
        }
    }

    pub(super) fn env(&self) -> InstallEnv {
        InstallEnv {
            windows: true,
            path_var: Some(self.bin.path().display().to_string()),
            pathext: Some(".EXE;.CMD".to_owned()),
            local_app_data: None,
            bundled_python_dir: None,
            npm_prefix: crate::runtime_bin::npm_global_dir(self.root.path()),
            resource_dir: None,
            run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
        }
    }

    pub(super) fn effects(
        &self,
        outcome: Result<RunOutput, RunError>,
        located: Option<&str>,
    ) -> FakeEffects {
        FakeEffects {
            env: Mutex::new(self.env()),
            outcome,
            located: located.map(str::to_owned),
            runs: Mutex::new(Vec::new()),
            lock: tokio::sync::Mutex::new(()),
        }
    }

    pub(super) fn preview(&self, request: &CliInstallPreviewRequest) -> CliInstallPreviewResponse {
        preview(self.root.path(), &self.tokens, request, &self.env())
    }

    pub(super) fn token(&self, request: &CliInstallPreviewRequest) -> String {
        match self.preview(request) {
            CliInstallPreviewResponse::Ok { preview_token, .. } => preview_token,
            other => panic!("preview failed: {other:?}"),
        }
    }

    pub(super) async fn commit_with(
        &self,
        request: &CliInstallCommitRequest,
        effects: &FakeEffects,
        now: Instant,
    ) -> CliInstallCommitResponse {
        // 尾表达式里的 future 临时值晚于局部变量释放；不借用局部变量，避免 future 带 drop 时 E0597。
        commit(
            self.root.path(),
            &self.tokens,
            request,
            effects,
            &Recorder::default().notify(),
            now,
        )
        .await
    }

    pub(super) async fn commit(
        &self,
        token: &str,
        effects: &FakeEffects,
        decision: InstallDecision,
    ) -> CliInstallCommitResponse {
        self.commit_with(
            &commit_request(token, decision, None),
            effects,
            Instant::now(),
        )
        .await
    }
}

pub(super) fn request(
    name: &str,
    source: InstallSource,
    package: &str,
) -> CliInstallPreviewRequest {
    CliInstallPreviewRequest {
        thread_id: THREAD.into(),
        name: name.into(),
        source,
        package: package.into(),
        npm_mode: None,
        unattended: None,
        gate_thread_id: None,
    }
}

pub(super) fn npx_request(name: &str, spec: &str) -> CliInstallPreviewRequest {
    let mut npx = request(name, InstallSource::Npm, spec);
    npx.npm_mode = Some(NpmMode::Npx);
    npx
}

pub(super) fn unattended() -> Option<Unattended> {
    Some(Unattended {
        mode: "full".into(),
        allowlist: Vec::new(),
    })
}

pub(super) fn commit_request(
    token: &str,
    decision: InstallDecision,
    unattended: Option<Unattended>,
) -> CliInstallCommitRequest {
    CliInstallCommitRequest {
        thread_id: THREAD.into(),
        preview_token: token.into(),
        approval: CliInstallApproval {
            approval_id: None,
            decision,
        },
        unattended,
        turn_id: None,
        gate_thread_id: None,
    }
}

pub(super) fn preview_code(response: &CliInstallPreviewResponse) -> &str {
    match response {
        CliInstallPreviewResponse::Error { error_code, .. } => error_code,
        other => panic!("expected error, got {other:?}"),
    }
}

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
    let mut not_windows = fx.env();
    not_windows.windows = false;
    let response = preview(fx.root.path(), &fx.tokens, &gh, &not_windows);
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
    let tsc = request("tsc", InstallSource::Npm, "typescript");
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
