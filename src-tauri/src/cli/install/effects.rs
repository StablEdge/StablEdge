//! commit 的副作用出口：运行环境、执行安装器、安装后定位。生产用 [`SystemEffects`]，测试注入假实现。
//!
//! 执行统一走 [`crate::security::exec::run_oneshot`]（piped / kill_on_drop / 无窗口 / host job），
//! stdin 置空，不经 shell；`.cmd` 入口（npm）由标准库按批处理规则转义参数。
//! 子进程 PATH 用定位安装器时的那份搜索路径：用内置 npm 时，它和包的安装脚本才找得到 node。
//! 工作目录固定为每次新建的空临时目录（[`fresh_workdir`]），不继承宿主 cwd，相对路径的本地包因此找不到；
//! 目录随调用结束删除。
//!
//! 系统包管理器来源不走上面这条路，用专门的执行器 [`super::system_run`]（[`Effects::run_elevated`]）：
//! 它不会到点就结束安装进程。

use super::constants::{
    CLI_INSTALL_OUTPUT_MAX_BYTES, CLI_INSTALL_TIMEOUT_SECS, CLI_INSTALL_WORKDIR_PREFIX,
};
use super::locate;
use super::package::InstallMode;
use super::pip_env::own_dir;
use super::resolve::InstallEnv;
use super::system_run;
use crate::mcp::constants_launch::ENV_PATH;
use crate::runtime_bin::npm_global_bin_dir;
use crate::security::exec::{run_oneshot, OneshotError};
use std::future::Future;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunError {
    /// 起不来或等待出错。
    Spawn(String),
    /// 超时被回收（秒）。
    Timeout(u64),
    /// 等管理员授权到点（秒）还没完成，提权程序已被结束，什么都没装。只有 [`Effects::run_elevated`] 会返回。
    NotAuthorized(u64),
    /// 到了等待上限（秒）安装还在跑，进程没有被结束。只有 [`Effects::run_elevated`] 会返回。
    StillRunning(u64),
}

/// 同一时间只跑一个安装器（winget / npm / pip 自己也不适合并发）。
static INSTALL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub trait Effects: Sync {
    fn env(&self) -> InstallEnv;
    /// 全局安装锁；commit 用 `try_lock`，拿不到立即失败。
    fn install_lock(&self) -> &tokio::sync::Mutex<()>;
    fn run(
        &self,
        program: &Path,
        args: &[String],
    ) -> impl Future<Output = Result<RunOutput, RunError>> + Send;
    /// 以管理员身份执行系统安装器（`program` 是提权程序）。默认转给 [`Effects::run`]，假实现不用另写。
    fn run_elevated(
        &self,
        program: &Path,
        args: &[String],
    ) -> impl Future<Output = Result<RunOutput, RunError>> + Send {
        self.run(program, args)
    }
    /// 同 [`Effects::run`]，另叠加安装时的环境变量（推荐目录条目的 `install_env`）。
    /// 默认忽略 `env`：只给不关心环境变量的测试替身用，生产实现必须覆盖。
    fn run_with_env(
        &self,
        program: &Path,
        args: &[String],
        env: &[(String, String)],
    ) -> impl Future<Output = Result<RunOutput, RunError>> + Send {
        let _ = env;
        self.run(program, args)
    }
    fn locate(
        &self,
        name: &str,
        mode: InstallMode,
        program: &Path,
    ) -> impl Future<Output = Option<String>> + Send;
}

/// 新建一个空的随机名临时目录作安装器 cwd；返回值 drop 时目录被删除。
pub(super) fn fresh_workdir() -> std::io::Result<tempfile::TempDir> {
    tempfile::Builder::new()
        .prefix(CLI_INSTALL_WORKDIR_PREFIX)
        .tempdir()
}

/// 构造安装器命令：args、stdin 置空、cwd 固定为 `workdir`。
pub(super) fn installer_command(
    program: &Path,
    args: &[String],
    workdir: &Path,
) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .current_dir(workdir);
    cmd
}

/// 把安装器子进程的 PATH 换成计划里的搜索路径（系统 → npm 全局 prefix → 内置运行时）。
pub(super) fn apply_search_path(cmd: &mut tokio::process::Command, env: &InstallEnv) {
    if let Some(path) = env.path_var.as_deref() {
        cmd.env(ENV_PATH, path);
    }
}

/// 宿主真实环境。
pub struct SystemEffects {
    pub resource_dir: PathBuf,
    pub user_root: PathBuf,
}

impl Effects for SystemEffects {
    fn env(&self) -> InstallEnv {
        InstallEnv::system(&self.resource_dir, &self.user_root)
    }

    fn install_lock(&self) -> &tokio::sync::Mutex<()> {
        &INSTALL_LOCK
    }

    async fn run(&self, program: &Path, args: &[String]) -> Result<RunOutput, RunError> {
        self.run_with_env(program, args, &[]).await
    }

    async fn run_with_env(
        &self,
        program: &Path,
        args: &[String],
        env: &[(String, String)],
    ) -> Result<RunOutput, RunError> {
        let workdir = fresh_workdir()
            .map_err(|error| RunError::Spawn(format!("create installer workdir: {error}")))?;
        let mut cmd = installer_command(program, args, workdir.path());
        apply_search_path(&mut cmd, &self.env());
        cmd.envs(env.iter().map(|(key, value)| (key, value)));
        let result = run_oneshot(cmd, CLI_INSTALL_TIMEOUT_SECS, CLI_INSTALL_OUTPUT_MAX_BYTES).await;
        // 每次调用的临时目录在此删除（失败也不影响安装结果）。
        let _ = workdir.close();
        match result {
            Ok(out) => Ok(RunOutput {
                exit_code: out.exit_code,
                stdout: out.stdout,
                stderr: out.stderr,
            }),
            Err(OneshotError::Timeout(t)) => Err(RunError::Timeout(t.secs)),
            Err(OneshotError::Spawn(message) | OneshotError::Wait(message)) => {
                Err(RunError::Spawn(message))
            }
        }
    }

    async fn run_elevated(&self, program: &Path, args: &[String]) -> Result<RunOutput, RunError> {
        system_run::run(program, args).await
    }

    async fn locate(&self, name: &str, mode: InstallMode, program: &Path) -> Option<String> {
        let npm_bin = npm_global_bin_dir(&self.user_root);
        let own = own_dir(mode, program, &npm_bin, self.env().pip.target());
        locate::locate_installed(name, mode, program, own.as_deref()).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_cwd_is_a_fresh_empty_dir_not_the_host_cwd() {
        let workdir = fresh_workdir().expect("workdir");
        let path = workdir.path().to_path_buf();
        assert!(path.is_dir());
        assert_eq!(std::fs::read_dir(&path).expect("read").count(), 0);
        let host_cwd = std::env::current_dir().expect("cwd");
        assert_ne!(path, host_cwd);
        assert!(!host_cwd.starts_with(&path));

        let args = vec!["install".to_owned(), "typescript".to_owned()];
        let cmd = installer_command(Path::new("npm"), &args, &path);
        assert_eq!(cmd.as_std().get_current_dir(), Some(path.as_path()));
        assert_ne!(cmd.as_std().get_current_dir(), Some(host_cwd.as_path()));

        let mut cmd = cmd;
        let env = InstallEnv {
            sources: super::super::tests::ALL_SOURCES,
            path_var: Some("C:\\sys;C:\\data\\npm-global;C:\\app\\node".to_owned()),
            pathext: None,
            local_app_data: None,
            bundled_python_dir: None,
            pip: super::super::pip_env::PipEnv::UserSite {
                python_file: super::super::constants::PYTHON_EXE_FILE,
            },
            npm_prefix: PathBuf::from("C:\\data\\npm-global"),
            resource_dir: None,
            run_scripts: super::super::constants::CLI_INSTALL_RUN_SCRIPTS_DEFAULT,
            system: None,
        };
        apply_search_path(&mut cmd, &env);
        let injected = cmd.as_std().get_envs().find(|(key, _)| **key == *ENV_PATH);
        assert_eq!(
            injected
                .and_then(|(_, value)| value)
                .and_then(|v| v.to_str()),
            env.path_var.as_deref()
        );

        let other = fresh_workdir().expect("second workdir");
        assert_ne!(other.path(), path.as_path());
        workdir.close().expect("close");
        assert!(!path.exists());
    }
}
