//! Linux：插件 Worker 经沙箱启动器启动。沙箱怎么搭、给 Worker 什么不给什么，见
//! `security/sandbox/linux_worker.rs`；这里只把「入口、解释器、数据目录」整理成它要的样子。
//!
//! 调用方手里的子进程是启动器（它会 execve 成外层 bubblewrap）。`terminate` 结束的是它，沙箱里的
//! 进程由 bwrap 的 `--die-with-parent` 和进程命名空间带走；`has_exited` 看的也是它。
//!
//! 启动器不在、沙箱探测没过、目录不合要求时返回错误（错误文字是 `SANDBOX_*` 码），并在本机日志里记一行
//! （只记码）：调用方拿到的只是一串错误文字，记不记由它，所以沙箱这一步拒了就在这里记。这里没有、
//! 以后也不得加「不经沙箱直接启动」的分支：那等于给要求沙箱的 Worker 开了一条裸进程的路。
//!
//! 和别的平台不一样的地方：
//!
//! - 清单里的 CPU 百分比要本机给得出整组资源上限才生效（systemd scope 加 cgroup，见
//!   `security/sandbox/linux_cgroup.rs`）；给不出时不限，Worker 照常在沙箱里启动，状态报告里写明。
//!   内存上限生效，交给沙箱的是清单值加上运行时自己占的那一截（`linux_memory.rs`）。
//! - Worker 可写的只有数据目录和宿主给它建的临时目录（路径在 `TMPDIR` 里，`HOME` 指到它下面的
//!   `home` 子目录，沙箱的 `/dev/shm` 是它下面的 `.dev-shm`）；没有 `/tmp`。临时目录每个 Worker 进程
//!   一个，由 [`PlatformController`] 拿着，Worker 结束时删。
//! - 解释器只给了名字、没给路径时（开发构建里内置解释器不在的回退）不启动。

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

use tokio::runtime::Handle;

use super::{executable_and_args, PluginStdin, PluginStdout, SandboxedChild};
use crate::security::sandbox::linux_worker::{
    self, SandboxedWorker, WorkerCommand, WorkerGroup, WorkerRoots,
};
use crate::security::sandbox::SandboxError;
use crate::security::skill_script::WorkerTemp;

/// 排在入口之后的固定参数，和别的平台一样。
const WORKER_FLAG: &str = "--stabledge-plugin";
const ENV_INSTANCE_ID: &str = "STABLEDGE_PLUGIN_INSTANCE_ID";
const ENV_HANDSHAKE_TOKEN: &str = "STABLEDGE_PLUGIN_HANDSHAKE_TOKEN";
const ENV_DATA_DIR: &str = "STABLEDGE_PLUGIN_DATA_DIR";

/// Linux 上 `SandboxedChild` 拿着的东西：启动器进程，和这个 Worker 的临时目录。
///
/// 定义在这里、由 `process.rs` 引用，是因为只有 Linux 要多拿一个临时目录；`child` 这个字段的名字和用法
/// 跟 macOS 的一样，`process.rs` 里查退出、结束的代码两个平台共用。类型是包了一层的 [`WatchedChild`]，那三个
/// 方法同名同用法。
pub struct PlatformController {
    pub(super) child: WatchedChild,
    /// 活着的时候一直拿着（目录上有锁，别的进程清残留时不删它），丢弃时删。只在丢弃的过程中是 `None`。
    temp: Option<WorkerTemp>,
    /// 这个 Worker 的整组资源上限（本机给不出时没有）。只是拿着：随这个结构一起丢弃时，沙箱那一层把它用的
    /// systemd slice 收掉（`security/sandbox/linux_cgroup_run.rs`）。排在最后，在进程被结束之后才丢弃。
    /// 放在堆上：它有一百多字节，直接放进来会让拿着本结构的枚举（`global_worker` 的 `WorkerController`）
    /// 两个分支大小差得太多。
    _group: Option<Box<WorkerGroup>>,
}

impl Drop for PlatformController {
    /// 先结束进程，再删它的临时目录。删目录有磁盘读写，而这里可能在异步任务里，所以交给阻塞线程；
    /// 不在运行时里（进程收尾时）就当场删。
    ///
    /// 结束信号发出去以后沙箱里的进程不是立刻全没，删的时候它们可能还在写：删的这一路按描述符走、不跟
    /// 符号链接（和脚本调用被取消时一样），没删干净的由以后某个进程清残留时收走。
    fn drop(&mut self) {
        // 调用方可能没问过退没退出就把它丢了，这里补看一眼：自己退出的把退出码交出去；还在跑的这一眼
        // 什么也不交。
        let _ = self.child.try_wait();
        // 已经退出时出错，不用管。
        let _ = self.child.start_kill();
        let Some(temp) = self.temp.take() else {
            return;
        };
        match Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn_blocking(move || drop(temp))),
            Err(_) => drop(temp),
        }
    }
}

/// 清单里的两项资源上限。
#[derive(Debug, Clone, Copy)]
pub(super) struct ManifestLimits {
    pub memory_mb: u32,
    /// 占整台机器的份额。
    pub cpu_percent: u32,
}

/// 参数和别的平台的 `spawn_worker` 一样。用不到的一个：沙箱不按插件建系统对象，所以不看插件 ID。
///
/// 会阻塞，必须在 tokio 运行时的阻塞线程上调用（`tokio::task::spawn_blocking` 里）。
#[allow(clippy::too_many_arguments)]
pub fn spawn_worker(
    entrypoint: &Path,
    runtime_executable: Option<&Path>,
    _plugin_id: &str,
    data_dir: Option<&Path>,
    instance_id: &str,
    handshake_token: &str,
    memory_mb: u32,
    cpu_percent: u32,
) -> io::Result<SandboxedChild> {
    spawn_linux_via(
        launch_packaged,
        entrypoint,
        runtime_executable,
        data_dir,
        instance_id,
        handshake_token,
        ManifestLimits {
            memory_mb,
            cpu_percent,
        },
    )
}

/// 正式入口起进程的那一步：用包里的启动器。
///
/// 测试构建里多一个口子：当前线程用 `test_support::with_launcher` 指定了假启动器时改用它。别的模块
/// （全局 Worker）的用例要从它自己的入口一路走到这里，没法像本模块的用例那样直接换 `launch`。没指定时
/// 和正式构建走的是同一句。
fn launch_packaged(
    roots: &WorkerRoots,
    command: WorkerCommand,
) -> Result<SandboxedWorker, SandboxError> {
    // 属性不能直接挂在 `if` 上，所以包一层块。
    #[cfg(test)]
    {
        if let Some(launcher) = test_support::launcher_for_this_thread() {
            return linux_worker::spawn_worker_via(&launcher, roots, command);
        }
    }
    linux_worker::spawn_worker(roots, command)
}

/// `launch` 是真正起进程的那一步，测试里换成指向假启动器的版本。
pub(super) fn spawn_linux_via(
    launch: impl FnOnce(&WorkerRoots, WorkerCommand) -> Result<SandboxedWorker, SandboxError>,
    entrypoint: &Path,
    runtime_executable: Option<&Path>,
    data_dir: Option<&Path>,
    instance_id: &str,
    handshake_token: &str,
    limits: ManifestLimits,
) -> io::Result<SandboxedChild> {
    // 启动器按字面绑定目录，所以先把目录解析成规范路径，后面的参数和环境变量都用解析后的写法。
    let (package_root, entrypoint) = resolve_in_dir(entrypoint)?;
    let data_dir = data_dir.map(Path::canonicalize).transpose()?;
    let memory_bytes = memory::memory_limit_bytes(&entrypoint, limits.memory_mb);
    let (program, mut args) = executable_and_args(&entrypoint, runtime_executable)?;
    // 入口本身可执行时用不到解释器，给了也不看。
    let (runtime_dir, program) = if program == entrypoint {
        (None, program)
    } else {
        let (directory, resolved) = resolve_in_dir(&program)?;
        (Some(directory), resolved)
    };
    args.push(OsString::from(WORKER_FLAG));

    let mut env = vec![
        (OsString::from(ENV_INSTANCE_ID), OsString::from(instance_id)),
        (
            OsString::from(ENV_HANDSHAKE_TOKEN),
            OsString::from(handshake_token),
        ),
    ];
    if let Some(data_dir) = &data_dir {
        env.push((
            OsString::from(ENV_DATA_DIR),
            data_dir.as_os_str().to_owned(),
        ));
    }
    let roots = WorkerRoots {
        package_root,
        runtime_dir,
        data_dir,
    };
    let command = WorkerCommand {
        program,
        args,
        env,
        memory_bytes,
        cpu_percent: Some(limits.cpu_percent),
    };
    let launched = launch(&roots, command).map_err(|error| {
        // 只记码，不带路径：目录不合要求时是哪个目录，`linux_worker.rs` 已经另记了一行。
        tracing::warn!(code = %error, "plugin worker was not started: the sandbox refused it");
        io::Error::other(error)
    })?;
    let SandboxedWorker {
        mut child,
        temp,
        group,
    } = launched;
    Ok(SandboxedChild {
        stdin: child
            .stdin
            .take()
            .map(|value| Box::pin(value) as PluginStdin),
        stdout: child
            .stdout
            .take()
            .map(|value| Box::pin(value) as PluginStdout),
        stderr: child
            .stderr
            .take()
            .map(|value| Box::pin(value) as PluginStdout),
        controller: PlatformController {
            child: WatchedChild::new(child, linux_worker::worker_exited),
            temp: Some(temp),
            _group: group.map(Box::new),
        },
    })
}

/// 把文件所在的目录解析成规范路径，文件名保持原样；返回（目录，文件）。
///
/// 文件名不解析：内置解释器常是指向带版本号文件的符号链接（`python3` 指向 `python3.12`），
/// 换成链接的目标会改掉解释器看到的自己的名字。只给了名字、没有目录的写法（`python`）在这里
/// 报错。
fn resolve_in_dir(path: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "worker path has no directory");
    let name = path.file_name().ok_or_else(invalid)?;
    let directory = path.parent().ok_or_else(invalid)?.canonicalize()?;
    let resolved = directory.join(name);
    Ok((directory, resolved))
}

/// 包了一层的子进程：头一次看到它退出时把退出码交给沙箱那一层。
#[path = "linux_watched_child.rs"]
mod watched;
use watched::WatchedChild;

/// 清单里的内存值怎么换成交给沙箱的上限。
#[path = "linux_memory.rs"]
mod memory;

/// 别的模块的测试（全局 Worker）也用这里的入口替身和「换成假启动器」的口子，所以对整个 crate 可见。
#[cfg(test)]
#[path = "linux_test_support.rs"]
pub(crate) mod test_support;

/// 拒绝启动的用例。
#[cfg(test)]
#[path = "../process_linux_tests.rs"]
mod tests;

/// 经假启动器起得来的用例。
#[cfg(test)]
#[path = "linux_spawn_tests.rs"]
mod spawn_tests;

#[cfg(test)]
#[path = "linux_e2e_tests.rs"]
mod e2e_tests;

/// 配真启动器和真 Node 的用例：清单里写小档内存的 Node Worker 起得来、占得到清单写的量。
#[cfg(test)]
#[path = "linux_e2e_memory_tests.rs"]
mod e2e_memory_tests;

/// 配真启动器的用例里专门验临时目录的。
#[cfg(test)]
#[path = "linux_e2e_temp_tests.rs"]
mod e2e_temp_tests;

/// 配真启动器的用例里专门验 `/dev/shm` 和 `HOME` 的。
#[cfg(test)]
#[path = "linux_e2e_shm_home_tests.rs"]
mod e2e_shm_home_tests;
