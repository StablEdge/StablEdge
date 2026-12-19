//! Linux 上插件 Worker 经假启动器起得来的用例：传给启动器什么、管道通不通、怎么算退出、临时目录什么时候删。
//! 「拒绝」的用例在 `../process_linux_tests.rs`。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::super::{PluginStdin, SandboxedChild};
use super::test_support::{
    start, MarkingEntry, MarkingRuntime, ScriptPackage, HANDSHAKE_TOKEN, INSTANCE_ID, RUN_ECHO,
};
use crate::security::sandbox::linux_test_support::{FakeLauncher, PROBE_USABLE};

/// `test_support::MEMORY_MB`（256）换成字节。入口本身是可执行文件时原样交给启动器，不加运行时那一截
/// （经解释器启动的见 `linux_memory_tests.rs`）。
const MEMORY_BYTES: &str = "268435456";
/// 进程自己退出后，最多等这么久必须能查到「已退出」。
const EXIT_DEADLINE: Duration = Duration::from_secs(5);
const EXIT_POLL: Duration = Duration::from_millis(10);

fn canonical(path: &Path) -> String {
    let resolved = path.canonicalize().expect("canonicalize");
    resolved.to_string_lossy().into_owned()
}

fn option_values(args: &[String], option: &str) -> Vec<String> {
    args.windows(2)
        .filter(|pair| pair[0] == option)
        .map(|pair| pair[1].clone())
        .collect()
}

/// `--` 之后的部分：程序和它的参数。
fn program_and_args(args: &[String]) -> &[String] {
    let separator = args.iter().position(|arg| arg == "--").expect("分隔符");
    &args[separator + 1..]
}

/// 假启动器记下的环境里的 `TMPDIR`：宿主给这个 Worker 建的临时目录。
fn temp_dir_of(launcher: &FakeLauncher) -> PathBuf {
    let env = launcher.run_env();
    let value = env.iter().find_map(|line| line.strip_prefix("TMPDIR="));
    PathBuf::from(value.expect("没有设 TMPDIR"))
}

/// 临时目录在阻塞线程上删，放手以后要等一下。
async fn wait_until_removed(path: &Path) {
    let deadline = Instant::now() + EXIT_DEADLINE;
    while path.exists() {
        assert!(Instant::now() < deadline, "临时目录没有删");
        tokio::time::sleep(EXIT_POLL).await;
    }
}

/// 往 Worker 的标准输入写一行 `ping`，确认从标准输出读回同一行。
///
/// 返回标准输入：调用方要一直拿着，一放手假启动器里的 `cat` 读到结尾就自己退出了。
async fn ping(child: &mut SandboxedChild) -> PluginStdin {
    let mut stdin = child.stdin.take().expect("stdin is a pipe");
    let stdout = child.stdout.take().expect("stdout is a pipe");
    assert!(child.stderr.is_some(), "stderr is a pipe");
    stdin.write_all(b"ping\n").await.expect("write");
    stdin.flush().await.expect("flush");
    let mut reply = String::new();
    BufReader::new(stdout)
        .read_line(&mut reply)
        .await
        .expect("read");
    assert_eq!(reply, "ping\n");
    stdin
}

#[tokio::test(flavor = "multi_thread")]
async fn executable_entry_goes_through_the_launcher_with_its_package_and_data() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let entry = MarkingEntry::new();
    let data_dir = tempfile::tempdir().expect("tempdir");
    let mut child = start(
        launcher.path(),
        entry.path(),
        None,
        Some(data_dir.path().to_path_buf()),
    )
    .await
    .expect("spawn");
    // 假启动器记完参数和环境才开始回话，读到回话再看记录。
    let _stdin = ping(&mut child).await;

    let args = launcher.run_args().expect("run 被调用");
    let package = canonical(&entry.root());
    let data = canonical(data_dir.path());
    assert_eq!(args[0], "run");
    assert!(option_values(&args, "--rx").contains(&package));
    let temp_dir = temp_dir_of(&launcher);
    let temp = temp_dir.to_string_lossy().into_owned();
    assert_eq!(option_values(&args, "--rw"), [data.as_str(), temp.as_str()]);
    assert!(temp_dir.is_dir(), "Worker 活着的时候临时目录在");
    assert_eq!(option_values(&args, "--cwd"), [package.as_str()]);
    assert_eq!(option_values(&args, "--net"), ["deny"]);
    assert_eq!(option_values(&args, "--rlimit-data"), [MEMORY_BYTES]);
    assert!(option_values(&args, "--rlimit-cpu").is_empty());
    assert_eq!(
        option_values(&args, "--env-pass"),
        [
            "STABLEDGE_PLUGIN_INSTANCE_ID",
            "STABLEDGE_PLUGIN_HANDSHAKE_TOKEN",
            "STABLEDGE_PLUGIN_DATA_DIR",
            "TMPDIR",
            "HOME",
        ]
    );
    let entry_path = format!("{package}/{}", MarkingEntry::NAME);
    assert_eq!(
        program_and_args(&args),
        [entry_path.as_str(), "--stabledge-plugin"]
    );

    let env = launcher.run_env();
    let has = |line: String| env.contains(&line);
    assert!(has(format!("STABLEDGE_PLUGIN_INSTANCE_ID={INSTANCE_ID}")));
    assert!(has(format!(
        "STABLEDGE_PLUGIN_HANDSHAKE_TOKEN={HANDSHAKE_TOKEN}"
    )));
    assert!(has(format!("STABLEDGE_PLUGIN_DATA_DIR={data}")));
    // 测试进程自己一定有 PATH；启动器看不到它，说明宿主的环境没有漏过去。
    assert!(std::env::var_os("PATH").is_some());
    assert!(!env.iter().any(|line| line.starts_with("PATH=")));
    // `HOME` 只有一个，是宿主给的临时目录下的 `home`，不是测试进程自己的主目录。
    let home = format!("HOME={}", temp_dir.join("home").display());
    let is_home = |line: &&String| line.starts_with("HOME=");
    assert_eq!(env.iter().filter(is_home).collect::<Vec<_>>(), [&home]);

    child.terminate().await;
    assert!(temp_dir.is_dir(), "调用方还拿着 Worker，临时目录不动");
    drop(child);
    wait_until_removed(&temp_dir).await;
    assert!(!entry.was_run(), "宿主不得绕过启动器执行入口");
}

/// 不调 terminate 直接放手（调用方出错提前返回时就是这样）：临时目录一样删。
#[tokio::test(flavor = "multi_thread")]
async fn dropping_a_running_worker_removes_its_temp_directory() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let entry = MarkingEntry::new();
    let mut child = start(launcher.path(), entry.path(), None, None)
        .await
        .expect("spawn");
    let _stdin = ping(&mut child).await;
    let temp_dir = temp_dir_of(&launcher);
    assert!(temp_dir.is_dir());

    drop(child);
    wait_until_removed(&temp_dir).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn script_entry_runs_under_its_runtime_with_the_install_root_bound() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let runtime = MarkingRuntime::new();
    let package = ScriptPackage::new();
    let mut child = start(
        launcher.path(),
        package.script(),
        Some(runtime.executable()),
        None,
    )
    .await
    .expect("spawn");
    let _stdin = ping(&mut child).await;

    let args = launcher.run_args().expect("run 被调用");
    let package_root = canonical(package.root());
    let install_root = canonical(runtime.install_root());
    let executable = option_values(&args, "--rx");
    assert!(executable.contains(&package_root));
    assert!(
        executable.contains(&install_root),
        "给整个安装根，不只是 bin"
    );
    let temp = temp_dir_of(&launcher).to_string_lossy().into_owned();
    assert_eq!(
        option_values(&args, "--rw"),
        [temp],
        "没有数据目录时可写的只有临时目录"
    );
    assert_eq!(
        option_values(&args, "--env-pass"),
        [
            "STABLEDGE_PLUGIN_INSTANCE_ID",
            "STABLEDGE_PLUGIN_HANDSHAKE_TOKEN",
            "TMPDIR",
            "HOME",
        ]
    );
    let interpreter = format!("{install_root}/bin/python3");
    let script_path = format!("{package_root}/main.py");
    assert_eq!(
        program_and_args(&args),
        [
            interpreter.as_str(),
            "-I",
            "-u",
            script_path.as_str(),
            "--stabledge-plugin",
        ]
    );

    child.terminate().await;
    assert!(!runtime.was_run(), "宿主不得绕过启动器执行解释器");
}

#[tokio::test(flavor = "multi_thread")]
async fn running_worker_is_reported_alive_until_terminated() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_ECHO);
    let entry = MarkingEntry::new();
    let mut child = start(launcher.path(), entry.path(), None, None)
        .await
        .expect("spawn");
    let _stdin = ping(&mut child).await;
    assert!(!child.has_exited().expect("has_exited"), "还在运行");

    child.terminate().await;
    assert!(child.has_exited().expect("has_exited"), "结束之后报已退出");
}

#[tokio::test(flavor = "multi_thread")]
async fn worker_that_exits_on_its_own_is_reported_exited() {
    // 启动器自己失败（退出码 125）时，调用方看到的就是 Worker 一启动就退出。
    let launcher = FakeLauncher::new(PROBE_USABLE, "exit 125");
    let entry = MarkingEntry::new();
    let mut child = start(launcher.path(), entry.path(), None, None)
        .await
        .expect("spawn");
    // 标准输出读到结尾，说明进程已经退出或正在退出。
    let stdout = child.stdout.take().expect("stdout is a pipe");
    let mut reply = String::new();
    BufReader::new(stdout)
        .read_line(&mut reply)
        .await
        .expect("read");
    assert_eq!(reply, "");
    let deadline = Instant::now() + EXIT_DEADLINE;
    while !child.has_exited().expect("has_exited") {
        assert!(Instant::now() < deadline, "进程没有退出");
        tokio::time::sleep(EXIT_POLL).await;
    }
}
