//! 测试夹具。
//! 副作用全部经 [`FakeEffects`] 注入：不跑真实安装器、不依赖本机装了什么。preview 的行为在
//! [`super::preview_tests`]，commit 的行为在 [`super::commit_tests`]，npm prefix 与 pip 解释器选择在 [`super::resolve_tests`]，pip 装进应用自有环境在
//! [`super::pip_env_tests`]，系统包管理器来源在 [`super::system_tests`]。夹具里来源取全部已知来源、pip 取用户级
//! 目录、系统包管理器取假安装器目录里的那一套，和跑测试的系统无关。

use super::super::service_tests::Recorder;
use super::commit::commit;
use super::constants::{
    CLI_INSTALL_RUN_SCRIPTS_DEFAULT, PYTHON_EXE_FILE, SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM,
    SOURCE_WINGET,
};
use super::dto::{
    CliInstallApproval, CliInstallCommitRequest, CliInstallCommitResponse,
    CliInstallPreviewRequest, CliInstallPreviewResponse, InstallDecision, InstallSource, NpmMode,
};
use super::effects::{Effects, RunError, RunOutput};
use super::package::InstallMode;
use super::pip_env::PipEnv;
use super::preview::preview;
use super::resolve::InstallEnv;
use super::system_pkg::{self, ELEVATOR_PROGRAM, SYSTEM_INSTALLERS};
use super::token::CliInstallTokenStore;
use crate::mcp::gateway_types::Unattended;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

const THREAD: &str = "t1";
/// 测试环境里的可用来源：全部已知来源，和跑测试的系统无关。
pub(super) const ALL_SOURCES: &[&str] = &[SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM];

pub(super) struct FakeEffects {
    pub(super) env: Mutex<InstallEnv>,
    outcome: Result<RunOutput, RunError>,
    located: Option<String>,
    pub(super) runs: Mutex<Vec<(String, Vec<String>)>>,
    /// 其中经 [`Effects::run_elevated`] 执行的次数。
    pub(super) elevated: AtomicUsize,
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
    async fn run_elevated(&self, program: &Path, args: &[String]) -> Result<RunOutput, RunError> {
        self.elevated.fetch_add(1, Ordering::SeqCst);
        self.run(program, args).await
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
        std::fs::write(bin.path().join(PYTHON_EXE_FILE), b"x").expect("python");
        for program in [ELEVATOR_PROGRAM, SYSTEM_INSTALLERS[0].program] {
            std::fs::write(bin.path().join(program), b"x").expect("system");
        }
        Self {
            bin,
            root: tempfile::tempdir().expect("root"),
            tokens: CliInstallTokenStore::new(),
        }
    }

    pub(super) fn env(&self) -> InstallEnv {
        InstallEnv {
            sources: ALL_SOURCES,
            path_var: Some(self.bin.path().display().to_string()),
            pathext: Some(".EXE;.CMD".to_owned()),
            local_app_data: None,
            bundled_python_dir: None,
            pip: PipEnv::UserSite {
                python_file: PYTHON_EXE_FILE,
            },
            npm_prefix: crate::runtime_bin::npm_global_dir(self.root.path()),
            resource_dir: None,
            run_scripts: CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
            system: system_pkg::detect_in(&[self.bin.path().to_path_buf()]),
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
            elevated: AtomicUsize::new(0),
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
