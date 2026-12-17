//! 插件 Worker 在 Linux 上的测试共用的东西：会留标记的入口程序和解释器替身、经假启动器
//! 启动的那一步、让正式入口在当前线程上改用假启动器的口子。
//!
//! 假启动器（`security/sandbox/linux_test_support.rs`）是一段记下参数和环境的 shell 脚本，
//! 不执行入口程序，所以「标记文件没出现」的意思是宿主自己没有绕过启动器去执行它。

use std::cell::RefCell;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::TempDir;

use super::super::SandboxedChild;
use super::{spawn_linux_via, ManifestLimits};
use crate::security::sandbox::linux_worker::{self, SandboxedWorker, WorkerCommand, WorkerRoots};
use crate::security::sandbox::SandboxError;

const ENTRY_NAME: &str = "worker";
const ENTRY_MODE: u32 = 0o755;
const MARKER_NAME: &str = "worker.ran";
const SCRIPT_NAME: &str = "main.py";
/// 入口程序万一被启动了，留给它写出标记文件的时间。
const SETTLE: Duration = Duration::from_millis(200);
pub(super) const INSTANCE_ID: &str = "instance-value";
pub(super) const HANDSHAKE_TOKEN: &str = "token-value";
pub(super) const MEMORY_MB: u32 = 256;
/// 清单里 CPU 百分比的一个合法值。配假启动器的入口不套整组上限，这个数到不了系统。
const CPU_PERCENT: u32 = 50;
/// 假启动器的 `run` 段：把标准输入原样写回标准输出，当一个会回话的 Worker。
pub(crate) const RUN_ECHO: &str = "exec cat";
/// 系统的临时目录。
pub(super) const SYSTEM_TMP: &str = "/tmp";
/// 配真启动器的用例把目录建在这里：在磁盘上，不在 `/tmp` 下面。
const DISK_TMP: &str = "/var/tmp";

/// 建一个不在 `/tmp` 下面的临时目录。绑进沙箱的几处都这样建，沙箱里就连 `/tmp` 这个名字都没有，
/// 用例对 `/tmp` 的断言只有一种，不随系统临时目录在哪而变。真实布局里这几处也不在 `/tmp` 下面。
pub(super) fn dir_outside_tmp() -> TempDir {
    let dir = tempfile::tempdir_in(DISK_TMP).expect("tempdir in /var/tmp");
    let resolved = dir.path().canonicalize().expect("canonicalize");
    assert!(!resolved.starts_with(SYSTEM_TMP), "/var/tmp 在 /tmp 里");
    dir
}

/// 在 `dir` 下写一个可执行程序：只要被执行，就在自己旁边留下一个标记文件。
fn write_marking_program(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    let script = format!("#!/bin/sh\necho ran > \"${{0%/*}}/{MARKER_NAME}\"\n");
    fs::write(&path, script).expect("write program");
    fs::set_permissions(&path, fs::Permissions::from_mode(ENTRY_MODE)).expect("chmod");
    path
}

/// 等一小会儿再看 `dir` 下有没有标记文件。
fn marker_appeared(dir: &Path) -> bool {
    std::thread::sleep(SETTLE);
    dir.join(MARKER_NAME).exists()
}

/// 一个可执行的入口程序：只要被执行，就在自己旁边留下一个标记文件。
pub(crate) struct MarkingEntry {
    dir: TempDir,
}

impl MarkingEntry {
    pub(crate) const NAME: &'static str = ENTRY_NAME;

    pub(crate) fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        write_marking_program(dir.path(), ENTRY_NAME);
        Self { dir }
    }

    /// 入口程序所在的目录。
    pub(crate) fn root(&self) -> PathBuf {
        self.dir.path().to_path_buf()
    }

    pub(crate) fn path(&self) -> PathBuf {
        self.dir.path().join(ENTRY_NAME)
    }

    /// 等一小会儿再看标记文件在不在。
    pub(crate) fn was_run(&self) -> bool {
        marker_appeared(self.dir.path())
    }
}

/// 一个假的内置解释器：`<安装根>/bin/python3`，被执行就在 `bin` 下留标记文件。
pub(super) struct MarkingRuntime {
    install_root: TempDir,
}

impl MarkingRuntime {
    const BIN_DIR: &'static str = "bin";
    const NAME: &'static str = "python3";

    pub(super) fn new() -> Self {
        let install_root = tempfile::tempdir().expect("tempdir");
        let bin = install_root.path().join(Self::BIN_DIR);
        fs::create_dir(&bin).expect("create bin");
        write_marking_program(&bin, Self::NAME);
        Self { install_root }
    }

    pub(super) fn install_root(&self) -> &Path {
        self.install_root.path()
    }

    pub(super) fn executable(&self) -> PathBuf {
        self.install_root
            .path()
            .join(Self::BIN_DIR)
            .join(Self::NAME)
    }

    pub(super) fn was_run(&self) -> bool {
        marker_appeared(&self.install_root.path().join(Self::BIN_DIR))
    }
}

/// 一个只有空脚本入口的包目录。
pub(super) struct ScriptPackage {
    dir: TempDir,
}

impl ScriptPackage {
    pub(super) fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join(SCRIPT_NAME), "").expect("write script");
        Self { dir }
    }

    pub(super) fn root(&self) -> &Path {
        self.dir.path()
    }

    pub(super) fn script(&self) -> PathBuf {
        self.dir.path().join(SCRIPT_NAME)
    }
}

thread_local! {
    /// 当前线程上，正式入口（`spawn_worker`）改用的启动器；没指定时为空。
    static LAUNCHER_FOR_THIS_THREAD: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
}

/// 正式入口起进程前来问：当前线程有没有指定假启动器。
pub(super) fn launcher_for_this_thread() -> Option<PathBuf> {
    LAUNCHER_FOR_THIS_THREAD.with(|slot| slot.borrow().clone())
}

/// 离开 [`with_launcher`] 时把指定清掉，`run` 中途 panic 也清：线程会被别的用例接着用。
struct ClearLauncherOnDrop;

impl Drop for ClearLauncherOnDrop {
    fn drop(&mut self) {
        LAUNCHER_FOR_THIS_THREAD.with(|slot| drop(slot.borrow_mut().take()));
    }
}

/// 在 `run` 执行期间，让当前线程上的正式入口改用 `launcher`（临时目录同样建在自带的基目录里，不碰
/// 本机应用目录）。只管当前线程：要包在真正调用 `spawn_worker` 的那条线程上，也就是阻塞线程的闭包里。
pub(crate) fn with_launcher<T>(launcher: PathBuf, run: impl FnOnce() -> T) -> T {
    LAUNCHER_FOR_THIS_THREAD.with(|slot| *slot.borrow_mut() = Some(launcher));
    let _clear = ClearLauncherOnDrop;
    run()
}

/// 这个入口、清单里这个内存值，宿主应当交给沙箱多少字节（含运行时那一截）。给别的模块的用例对数用。
pub(crate) fn memory_limit_bytes(entrypoint: &Path, memory_mb: u32) -> u64 {
    super::memory::memory_limit_bytes(entrypoint, memory_mb)
}

/// 经指定的启动器启动；Worker 的临时目录建在自带的基目录里，不碰本机应用目录（`spawn_worker_via`）。
fn launch_via(
    launcher: PathBuf,
) -> impl FnOnce(&WorkerRoots, WorkerCommand) -> Result<SandboxedWorker, SandboxError> {
    move |roots: &WorkerRoots, command: WorkerCommand| {
        linux_worker::spawn_worker_via(&launcher, roots, command)
    }
}

/// 照正式调用方的样子，在 tokio 的阻塞线程上经指定的启动器启动。
pub(super) async fn start(
    launcher: PathBuf,
    entrypoint: PathBuf,
    runtime: Option<PathBuf>,
    data_dir: Option<PathBuf>,
) -> io::Result<SandboxedChild> {
    tokio::task::spawn_blocking(move || {
        spawn_linux_via(
            launch_via(launcher),
            &entrypoint,
            runtime.as_deref(),
            data_dir.as_deref(),
            INSTANCE_ID,
            HANDSHAKE_TOKEN,
            ManifestLimits {
                memory_mb: MEMORY_MB,
                cpu_percent: CPU_PERCENT,
            },
        )
    })
    .await
    .expect("spawn task")
}
