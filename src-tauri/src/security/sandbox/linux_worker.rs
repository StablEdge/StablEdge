//! 长驻的 Worker 进程经沙箱启动器启动（插件 Worker、策略不是「不受限」的全局 Worker）。
//!
//! 和 `linux.rs` 的一次性调用用同一个启动器、同一份探测结论。差别：进程长驻，标准输入、输出、
//! 错误输出都留给调用方当管道，没有超时，宿主不读它的结果。启动器不在、探测没过、目录不合
//! 要求，一律返回错误；这里没有、以后也不得加「不经启动器直接启动」的分支。
//!
//! # 给 Worker 什么
//!
//! | 给的 | 启动器选项 |
//! |---|---|
//! | 包目录（入口所在的目录） | `--rx`，也是工作目录（`--cwd`） |
//! | 解释器的安装根（见 `linux_worker_roots.rs`） | `--rx`；解释器在系统目录里就不另给 |
//! | 数据目录 | `--rw` |
//! | 临时目录 | `--rw`，路径经 `TMPDIR` 告诉 Worker；见下面「临时目录」 |
//! | 系统目录 | 同一次性调用（`linux_args.rs` 的 `SystemRoots`） |
//! | `/dev/shm` | `--shm-dir`，给的是临时目录下的 `.dev-shm` 子目录（和一次性调用同一个名字） |
//! | 网络 | `--net deny` |
//! | 内存上限（每个进程） | `--rlimit-data` |
//! | 内存上限（所有进程加起来） | 不是启动器选项：套在启动器前面的那层 systemd scope（`linux_cgroup.rs`），数由每进程上限推出来。超了整组结束，宿主记一行日志；调用方看到的和 Worker 自己退出一样（`linux_cgroup_run.rs`） |
//! | CPU 上限 | 同一层 scope |
//! | 环境变量 | 调用方点名的那几个，经 `--env-pass`；宿主的环境一个都不传。另外加两个：`TMPDIR`
//!   （临时目录本身）和 `HOME`（临时目录下的 `home` 子目录） |
//!
//! 故意不给的：
//!
//! - `--rlimit-cpu`。它限的是累计 CPU 时间，长驻的进程迟早用完。清单里的 CPU 百分比由整组上限管：
//!   本机给得出时套 `CPUQuota`，给不出时不限、状态报告里写明，Worker 照常经启动器启动。
//!
//! `/dev/shm` 和 `HOME` 都在临时目录下面，随 Worker 结束一起删，不放开新的可写位置；要长期留的东西
//! 插件应当写数据目录。已知限制：`/dev/shm` 不设大小上限（和一次性调用一样），它占的是磁盘，不算进
//! `--rlimit-data`。
//!
//! # 临时目录
//!
//! 沙箱里没有 `/tmp`（根是只读的空目录树，只有绑进来的那几处）。每个 Worker 进程给一个宿主当场建的
//! 目录 `<本机应用目录>/sandbox-tmp/worker-<12 位>`，经 `TMPDIR` 告诉它；它下面还有两个子目录：
//! `.dev-shm`（绑到沙箱的 `/dev/shm`）和 `home`（当 `HOME`）。Worker 结束（[`SandboxedWorker`]
//! 被丢弃）时整个目录一起删。目录怎么建、锁、清残留、删，和 Skill 脚本的调用目录是同一份代码
//! （`security/skill_script/call_temp/worker.rs`）。建不出来就不启动，不退回「没有临时目录照样启动」。
//! 要绑的包目录、解释器安装根、数据目录和 `sandbox-tmp` 叠在一起时也不启动
//! （`linux_worker_roots.rs` 的 `check_apart_from_temp`）。已知限制：不限制里面占用的磁盘空间。
//!
//! # 怎么结束
//!
//! 返回的子进程是外层 bwrap（启动器的 `run` 会 execve 成它）。调用方结束它，沙箱里的进程由
//! bwrap 的 `--die-with-parent` 和进程命名空间带走；宿主崩溃走同一个机制，所以必须经
//! `process::spawn_thread` 的专用线程启动。
//!
//! # 启动器自己失败
//!
//! 参数不合启动器的要求、沙箱建不起来时，启动器以 125 退出并在 stderr 写一行
//! `stabledge-sandbox: SBX_<码>: …`。对调用方来说就是 Worker 一启动就退出，那一行在它收到的
//! stderr 里。这里不读 stderr；调用方看到 Worker 自己退出时把退出码交回来，是 125 就让探测结论作废，
//! 非 0 就让整组上限的结论作废（`linux_worker_exit.rs`）。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use tokio::process::Child;
use tokio::runtime::Handle;

pub(crate) use super::linux::WorkerGroup;
use super::linux::{
    launcher_command, GroupGate, GroupLimits, GROUP_GATE, LAUNCHER_PATH, PROBE_GATE, SHM_DIR_NAME,
};
use super::linux_args::{
    env_names, push_pair, push_paths, SystemRoots, NET_DENY, OPT_CWD, OPT_ENV_PASS, OPT_EXECUTABLE,
    OPT_NET, OPT_READONLY, OPT_RLIMIT_DATA, OPT_SHM_DIR, OPT_WRITABLE, PROGRAM_SEPARATOR,
    SUBCOMMAND_RUN,
};
use super::linux_probe::ProbeGate;
use super::linux_worker_roots::{
    check_apart_from_temp, check_roots, protected_user_dirs, ProtectedDir, RootRefusal,
};
use super::policy::group_memory_bytes;
use super::SandboxError;
use crate::process::spawn_thread;
use crate::security::skill_script::{WorkerTemp, WorkerTempUnavailable};

/// 把临时目录的路径告诉 Worker 的环境变量。
const ENV_TMPDIR: &str = "TMPDIR";
/// 把假主目录的路径告诉 Worker 的环境变量。很多库找不到 `HOME` 直接报错。
const ENV_HOME: &str = "HOME";
/// 临时目录下当 `HOME` 用的子目录名。和 `TMPDIR`（临时目录本身）分开，Worker 往主目录写的东西
/// 不会和它的临时文件混在一处。
const HOME_DIR_NAME: &str = "home";

/// Worker 看得到的目录。都必须是规范路径（绝对路径，符号链接已解析）：启动器按字面绑定，
/// 不替调用方解析。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorkerRoots {
    /// 包目录：入口所在的目录。只读、可执行，也是工作目录。
    pub package_root: PathBuf,
    /// 解释器所在的目录。入口本身就是可执行文件时没有。
    pub runtime_dir: Option<PathBuf>,
    /// 数据目录，可写。另一处可写的是宿主当场建的临时目录，不由调用方给。
    pub data_dir: Option<PathBuf>,
}

/// 起来了的 Worker：外层 bwrap 的子进程，和它的临时目录（丢弃时删）。调用方要拿着临时目录直到
/// Worker 结束：拿着的时候目录上有锁，别的进程清残留时不会删它。
#[derive(Debug)]
pub(crate) struct SandboxedWorker {
    pub child: Child,
    pub temp: WorkerTemp,
    /// 套了整组上限时有。调用方同样要拿到 Worker 结束：丢弃时收掉这个 Worker 用的 slice。
    pub group: Option<WorkerGroup>,
}

/// 在沙箱里执行什么。
#[derive(Debug, Clone)]
pub(crate) struct WorkerCommand {
    /// 解释器，或者入口本身。必须在 [`WorkerRoots`] 给的目录或系统目录里。
    pub program: PathBuf,
    pub args: Vec<OsString>,
    /// 交给 Worker 的环境变量。除了这些，Worker 只多看到 bwrap 自己设的 `PWD` 和这里加的 `TMPDIR`。
    pub env: Vec<(OsString, OsString)>,
    /// 内存上限（字节）。
    pub memory_bytes: u64,
    /// CPU 百分比（占整台机器的份额），经整组上限给。`None` 是不设。
    pub cpu_percent: Option<u32>,
}

/// 经启动器启动一个长驻 Worker，三个标准流都是管道。
///
/// 会阻塞（首次调用要等探测），而且必须在 tokio 运行时的**阻塞线程**上调用
/// （`tokio::task::spawn_blocking` 里）：在异步任务里直接调会 panic，不在运行时里调返回
/// `SANDBOX_SPAWN_FAILED`。
pub(crate) fn spawn_worker(
    roots: &WorkerRoots,
    command: WorkerCommand,
) -> Result<SandboxedWorker, SandboxError> {
    spawn_worker_with(
        Path::new(LAUNCHER_PATH),
        &PROBE_GATE,
        &GROUP_GATE,
        &protected_user_dirs(),
        WorkerTemp::create,
        roots,
        command,
    )
}

/// 测试入口（换启动器、换临时目录的基目录），别的模块的测试也用。
#[cfg(test)]
#[path = "linux_worker_test_entry.rs"]
mod test_entry;
#[cfg(test)]
pub(crate) use test_entry::{packaged_launcher_present, spawn_worker_in, spawn_worker_via};

/// 启动器路径、两份探测结论、受保护的目录、临时目录怎么建都由参数给，测试里换成假的。
pub(super) fn spawn_worker_with(
    launcher: &Path,
    gate: &ProbeGate,
    groups: &GroupGate,
    protected: &[ProtectedDir],
    make_temp: impl FnOnce() -> Result<WorkerTemp, WorkerTempUnavailable>,
    roots: &WorkerRoots,
    mut command: WorkerCommand,
) -> Result<SandboxedWorker, SandboxError> {
    if !launcher.is_file() {
        return Err(SandboxError::Unavailable);
    }
    let system = SystemRoots::detect(Path::exists);
    let runtime_root = check_roots(roots, &system, protected).map_err(refused)?;
    // 探测要等启动器的子进程，而这是同步函数：借调用方所在运行时的句柄等。
    let runtime = Handle::try_current().map_err(|_| SandboxError::Spawn)?;
    runtime.block_on(gate.ensure_usable(launcher))?;

    // 临时目录到这一步才建：前面没过的不留下东西。建不出来的原因它自己记了日志。后面再出错时
    // `temp` 随提前返回被丢弃，目录当场删掉。
    let temp = make_temp().map_err(|_| SandboxError::Setup)?;
    check_apart_from_temp(roots, runtime_root.as_deref(), temp.base()).map_err(refused)?;
    // `/dev/shm` 和 `HOME` 都在临时目录下：随 Worker 结束一起删，不放开新的可写位置。启动器要
    // `--shm-dir` 指的目录已经存在（和一次性调用一样，`linux.rs`）。
    std::fs::create_dir(temp.path().join(SHM_DIR_NAME)).map_err(|_| SandboxError::Setup)?;
    let home_dir = temp.path().join(HOME_DIR_NAME);
    std::fs::create_dir(&home_dir).map_err(|_| SandboxError::Setup)?;
    let temp_dir = temp.path().as_os_str().to_owned();
    command.env.push((OsString::from(ENV_TMPDIR), temp_dir));
    command
        .env
        .push((OsString::from(ENV_HOME), home_dir.into_os_string()));

    let args = build_worker_args(
        roots,
        runtime_root.as_deref(),
        temp.path(),
        &command,
        &system,
    );
    // 整组上限：内存由每进程上限推出来（`policy.rs`），CPU 照清单给。
    let limits = GroupLimits {
        memory_bytes: Some(group_memory_bytes(command.memory_bytes)),
        cpu_percent: command.cpu_percent,
    };
    let scope = runtime.block_on(groups.scope_for(limits, &command.env));
    let mut launcher_command = launcher_command(scope.as_ref(), launcher, args, command.env);
    launcher_command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let spawned = spawn_thread::spawn_tokio_blocking(launcher_command);
    let child = spawned.map_err(|_| SandboxError::Spawn)?;
    // 起来以后才开始盯：没起来就没有 slice 要收。
    let group = scope.map(|scope| WorkerGroup::guard(&scope, &runtime));
    Ok(SandboxedWorker { child, temp, group })
}

/// 目录不合要求：路径只进本机日志；给调用方（插件一侧）的只有统一的错误，不带路径。
fn refused(refusal: RootRefusal) -> SandboxError {
    tracing::warn!(
        directory = refusal.role,
        path = %refusal.path.display(),
        reason = ?refusal.reason,
        "要绑进沙箱的目录不合要求，不启动 Worker"
    );
    SandboxError::Setup
}

/// `stabledge-sandbox` 之后的全部参数。调用前须先过 [`check_roots`]，`runtime_root` 是它的
/// 返回值；`temp_dir` 是宿主给这个 Worker 建的临时目录。顺序固定，改动时同步改
/// `linux_worker_tests.rs`。
pub(super) fn build_worker_args(
    roots: &WorkerRoots,
    runtime_root: Option<&Path>,
    temp_dir: &Path,
    command: &WorkerCommand,
    system: &SystemRoots,
) -> Vec<OsString> {
    let mut args = vec![OsString::from(SUBCOMMAND_RUN)];
    push_paths(&mut args, OPT_READONLY, &system.readonly);
    push_paths(&mut args, OPT_EXECUTABLE, &system.executable);
    let package_root = roots.package_root.as_os_str();
    push_pair(&mut args, OPT_EXECUTABLE, package_root.to_owned());
    if let Some(root) = runtime_root {
        push_pair(&mut args, OPT_EXECUTABLE, root.as_os_str().to_owned());
    }
    if let Some(data_dir) = &roots.data_dir {
        push_pair(&mut args, OPT_WRITABLE, data_dir.as_os_str().to_owned());
    }
    push_pair(&mut args, OPT_WRITABLE, temp_dir.as_os_str().to_owned());
    push_pair(&mut args, OPT_NET, OsString::from(NET_DENY));
    push_pair(
        &mut args,
        OPT_RLIMIT_DATA,
        OsString::from(command.memory_bytes.to_string()),
    );
    push_pair(&mut args, OPT_CWD, package_root.to_owned());
    push_pair(
        &mut args,
        OPT_SHM_DIR,
        temp_dir.join(SHM_DIR_NAME).as_os_str().to_owned(),
    );
    for name in env_names(&command.env) {
        push_pair(&mut args, OPT_ENV_PASS, name.clone());
    }
    args.push(OsString::from(PROGRAM_SEPARATOR));
    args.push(command.program.as_os_str().to_owned());
    args.extend(command.args.iter().cloned());
    args
}

/// Worker 自己退出后沙箱这一层做的事。
#[path = "linux_worker_exit.rs"]
mod exit;
pub(crate) use exit::worker_exited;

/// 参数怎么拼；这里的几个造数据的函数别的测试文件也用。
#[cfg(test)]
#[path = "linux_worker_tests.rs"]
pub(super) mod tests;

/// 经假启动器真的起进程。
#[cfg(test)]
#[path = "linux_worker_spawn_tests.rs"]
mod spawn_tests;

/// 配真 `systemd-run`、真启动器：Worker 真的待在自己的 scope 里，放手或强杀后都不留。
#[cfg(test)]
#[path = "linux_worker_group_e2e_tests.rs"]
mod group_e2e_tests;
