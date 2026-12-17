//! 长驻 Worker：经假启动器真的起进程。验的是宿主这一侧：什么时候不启动、管道通不通、
//! 启动器收到什么参数和环境、临时目录什么时候在什么时候删。临时目录都建在用例自带的基目录里。

use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::super::linux::no_groups;
use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{FakeLauncher, PROBE_USABLE};
use super::super::SandboxError;
use super::tests::command;
use super::{spawn_worker_with, SandboxedWorker, WorkerCommand, WorkerRoots};
use crate::security::skill_script::{WorkerTemp, WorkerTempUnavailable};

/// 假启动器的 `run` 段：把标准输入原样写回标准输出，当一个会回话的 Worker。
const RUN_ECHO: &str = "exec cat";
const PROBE_UNUSABLE: &str =
    "echo proto=$proto; echo usable=no; echo reason=SBX_USERNS_APPARMOR; exit 1";
const MISSING_LAUNCHER: &str = "/nonexistent/stabledge-sandbox";

/// 真实存在的包目录、解释器目录和数据目录，都是规范路径。
struct Dirs {
    /// 只为持有目录：随这个值一起删。
    _root: TempDir,
    roots: WorkerRoots,
}

impl Dirs {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let base = root.path().canonicalize().expect("canonical tempdir");
        let dir = |name: &str| {
            let path = base.join(name);
            fs::create_dir_all(&path).expect("create fixture dir");
            path
        };
        let roots = WorkerRoots {
            package_root: dir("package"),
            runtime_dir: Some(dir("runtime/bin")),
            data_dir: Some(dir("data")),
        };
        Self { _root: root, roots }
    }

    fn command(&self) -> WorkerCommand {
        let runtime_dir = self.roots.runtime_dir.as_ref().expect("runtime dir");
        command(&runtime_dir.join("python3").to_string_lossy())
    }
}

/// 照正式调用方的样子，在 tokio 的阻塞线程上启动；临时目录由 `make_temp` 建。
async fn spawn_with_temp(
    launcher: PathBuf,
    dirs: &Dirs,
    make_temp: impl FnOnce() -> Result<WorkerTemp, WorkerTempUnavailable> + Send + 'static,
) -> Result<SandboxedWorker, SandboxError> {
    let (roots, command) = (dirs.roots.clone(), dirs.command());
    tokio::task::spawn_blocking(move || {
        spawn_worker_with(
            &launcher,
            &ProbeGate::new(),
            &no_groups(),
            &[],
            make_temp,
            &roots,
            command,
        )
    })
    .await
    .expect("spawn task")
}

async fn spawn_on_blocking_thread(
    launcher: PathBuf,
    dirs: &Dirs,
) -> Result<SandboxedWorker, SandboxError> {
    spawn_with_temp(launcher, dirs, WorkerTemp::in_own_base).await
}

/// 等假启动器记完参数和环境：它记完才开始回话。返回标准输入，调用方拿着它 Worker 才不退出。
async fn wait_until_recorded(worker: &mut SandboxedWorker) -> tokio::process::ChildStdin {
    let mut stdin = worker.child.stdin.take().expect("stdin");
    let stdout = worker.child.stdout.take().expect("stdout");
    stdin.write_all(b"ready?\n").await.expect("write");
    let mut line = String::new();
    BufReader::new(stdout)
        .read_line(&mut line)
        .await
        .expect("read");
    stdin
}

#[test]
fn missing_launcher_is_unavailable() {
    let dirs = Dirs::new();
    let result = spawn_worker_with(
        Path::new(MISSING_LAUNCHER),
        &ProbeGate::new(),
        &no_groups(),
        &[],
        WorkerTemp::in_own_base,
        &dirs.roots,
        dirs.command(),
    );
    assert!(matches!(result, Err(SandboxError::Unavailable)));
}

#[test]
fn outside_a_tokio_runtime_nothing_is_started() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let dirs = Dirs::new();
    let result = spawn_worker_with(
        &launcher.path(),
        &ProbeGate::new(),
        &no_groups(),
        &[],
        WorkerTemp::in_own_base,
        &dirs.roots,
        dirs.command(),
    );
    assert!(matches!(result, Err(SandboxError::Spawn)));
    assert_eq!(launcher.probe_count(), 0);
    assert!(launcher.run_args().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn unusable_sandbox_is_unavailable_and_the_worker_is_never_started() {
    let launcher = FakeLauncher::new(PROBE_UNUSABLE, RUN_ECHO);
    let dirs = Dirs::new();
    let result = spawn_on_blocking_thread(launcher.path(), &dirs).await;
    assert!(matches!(result, Err(SandboxError::Unavailable)));
    assert_eq!(launcher.probe_count(), 1);
    assert!(launcher.run_args().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_roots_stop_before_the_launcher_is_touched() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let mut dirs = Dirs::new();
    dirs.roots.data_dir = Some(dirs.roots.package_root.join("data"));
    let result = spawn_on_blocking_thread(launcher.path(), &dirs).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert_eq!(launcher.probe_count(), 0);
    assert!(launcher.run_args().is_none());
}

/// 临时目录建不出来：不启动，不退回「没有临时目录照样启动」。
#[tokio::test(flavor = "multi_thread")]
async fn without_a_temp_directory_the_worker_is_never_started() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let dirs = Dirs::new();
    let result = spawn_with_temp(launcher.path(), &dirs, || Err(WorkerTempUnavailable)).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert!(launcher.run_args().is_none());
}

/// 数据目录在临时目录的基目录里：不启动，刚建的临时目录也不留下。
#[tokio::test(flavor = "multi_thread")]
async fn a_data_directory_inside_the_temp_base_stops_the_worker() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let mut dirs = Dirs::new();
    let base = dirs.roots.package_root.with_file_name("sandbox-tmp");
    let data_dir = base.join("data");
    fs::create_dir_all(&data_dir).expect("create data dir");
    dirs.roots.data_dir = Some(data_dir);
    let temp_base = base.clone();
    let make_temp = move || WorkerTemp::in_base(&temp_base);
    let result = spawn_with_temp(launcher.path(), &dirs, make_temp).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert!(launcher.run_args().is_none());
    let left: Vec<_> = fs::read_dir(&base)
        .expect("read base")
        .map(|entry| entry.expect("entry").file_name())
        .collect();
    assert_eq!(left, ["data"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn worker_talks_over_its_pipes_and_stops_when_killed() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let dirs = Dirs::new();
    let worker = spawn_on_blocking_thread(launcher.path(), &dirs).await;
    let SandboxedWorker {
        mut child,
        temp,
        group,
    } = worker.expect("spawn");
    assert!(temp.path().is_dir());
    assert!(group.is_none(), "这里没给整组上限的结论，不套");
    let mut stdin = child.stdin.take().expect("stdin is a pipe");
    let stdout = child.stdout.take().expect("stdout is a pipe");
    assert!(child.stderr.is_some(), "stderr is a pipe");

    stdin.write_all(b"ping\n").await.expect("write");
    stdin.flush().await.expect("flush");
    let mut line = String::new();
    BufReader::new(stdout)
        .read_line(&mut line)
        .await
        .expect("read");
    assert_eq!(line, "ping\n");
    assert!(child.try_wait().expect("try_wait").is_none(), "还在运行");

    child.start_kill().expect("kill");
    let status = child.wait().await.expect("wait");
    assert!(!status.success());
}

#[tokio::test(flavor = "multi_thread")]
async fn launcher_gets_the_roots_and_only_the_given_environment() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let dirs = Dirs::new();
    let worker = spawn_on_blocking_thread(launcher.path(), &dirs).await;
    let mut worker = worker.expect("spawn");
    let _stdin = wait_until_recorded(&mut worker).await;
    let temp_dir = worker.temp.path().to_path_buf();
    assert!(temp_dir.is_dir(), "Worker 活着的时候临时目录在");
    assert!(
        temp_dir.join(".dev-shm").is_dir(),
        "宿主上没建绑到 /dev/shm 的那个子目录"
    );
    assert!(
        temp_dir.join("home").is_dir(),
        "宿主上没建当 HOME 的那个子目录"
    );
    worker.child.start_kill().expect("kill");
    worker.child.wait().await.expect("wait");
    assert!(temp_dir.is_dir(), "调用方还拿着，目录不动");
    // 调用方放手时删。
    drop(worker);
    assert!(!temp_dir.exists());

    let args = launcher.run_args().expect("run 被调用");
    let path = |path: &Path| path.to_string_lossy().into_owned();
    let values = |option: &str| {
        args.windows(2)
            .filter(|pair| pair[0] == option)
            .map(|pair| pair[1].clone())
            .collect::<Vec<_>>()
    };
    let package_root = path(&dirs.roots.package_root);
    let runtime_dir = dirs.roots.runtime_dir.as_ref().expect("runtime dir");
    let install_root = path(runtime_dir.parent().expect("install root"));
    assert_eq!(args[0], "run");
    let executable = values("--rx");
    assert!(executable.contains(&"/usr".to_owned()));
    assert!(executable.contains(&package_root));
    assert!(executable.contains(&install_root));
    let data_dir = path(dirs.roots.data_dir.as_ref().expect("data dir"));
    assert_eq!(values("--rw"), [data_dir, path(&temp_dir)]);
    assert_eq!(values("--cwd"), [package_root]);
    assert_eq!(values("--shm-dir"), [path(&temp_dir.join(".dev-shm"))]);
    assert_eq!(values("--net"), ["deny"]);
    let passed = ["WORKER_TOKEN", "WORKER_ID", "TMPDIR", "HOME"];
    assert_eq!(values("--env-pass"), passed);

    let env = launcher.run_env();
    assert!(env.iter().any(|line| line == "WORKER_TOKEN=token-value"));
    assert!(env.iter().any(|line| line == "WORKER_ID=id-value"));
    // 临时目录经 TMPDIR 告诉 Worker；HOME 是它下面的 home 子目录，不是账号的主目录。
    let tmpdir = format!("TMPDIR={}", temp_dir.display());
    assert!(env.contains(&tmpdir));
    let home = format!("HOME={}", temp_dir.join("home").display());
    assert!(env.contains(&home));
    // 测试进程自己一定有 PATH；启动器看不到它，说明宿主的环境没有漏过去。
    assert!(std::env::var_os("PATH").is_some());
    assert!(!env.iter().any(|line| line.starts_with("PATH=")));
}
