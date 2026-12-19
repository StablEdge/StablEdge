//! 一次 Skill 脚本调用的临时目录：沙箱里的 `HOME`、`TMPDIR`，Linux 上 `/dev/shm` 也落在它下面。
//!
//! Windows、macOS 沿用系统临时目录。Linux 上放到 `<本机应用目录>/sandbox-tmp/call-<12 位十六进制>`：
//! 不少发行版的 `/tmp` 是 tmpfs（Fedora 默认如此），脚本写的临时文件和共享内存会记在内存上、
//! 不受沙箱的内存上限约束，启动器也因此拒绝把内存文件系统上的目录当 `/dev/shm`。本机应用目录
//! 自己落在内存文件系统上时不换地方，直接报 [`SkillScriptError::SandboxTempOnMemoryFs`]。
//!
//! 沙箱里能碰到基目录下东西的只有宿主当场建的那个子目录：没有任何地方按目录名放行路径。工作区
//! 就是基目录或在它里面时不执行；工作区包住基目录（主目录当工作区）时照常执行，基目录由执行层
//! 遮住。只读和可执行的根（Skill 快照、运行时）和基目录叠在一起时不执行。都见 apart.rs。
//!
//! 目录都是 0700。每次调用一个子目录，执行完删除；宿主被强杀留下的子目录，在本进程首次使用时
//! 清掉（sweep.rs）。同一个本机应用目录不止一个进程用（第二个宿主进程、命令行版、dev 构建和安装版），
//! 所以调用期间宿主一直拿着子目录上的锁，清理的一方锁得上才删（in_use.rs）；不看目录有多旧，
//! 不记 PID。存储域 `machine.sandbox_tmp`，见 docs/data-lifecycle.md。
//!
//! 删调用目录时脚本可能还在跑（调用被取消或超时时），删的这一路按描述符走、不跟符号链接，见
//! private_dir.rs 和 owner_access.rs。
//!
//! Linux 上长驻 Worker 的临时目录也在这个基目录下，名字是 `worker-<12 位十六进制>`，建、锁、清、删
//! 和调用目录是同一套，见 worker.rs。

mod apart;
mod in_use;
mod mountinfo;
#[cfg(target_os = "linux")]
mod owner_access;
mod private_dir;
mod sweep;
#[cfg(target_os = "linux")]
pub(crate) mod unpack;
#[cfg(target_os = "linux")]
mod worker;

use super::error::SkillScriptError;
use super::prepare::blocking;
use super::runtime::RuntimeCommand;
use apart::keep_apart;
use in_use::DirLock;
use private_dir::{make_private_dir, prepare_base, remove_tree};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Once};

#[cfg(target_os = "linux")]
pub(crate) use worker::{WorkerTemp, WorkerTempUnavailable};

const SYSTEM_TEMP_PREFIX: &str = "stabledge-skill-script-";
const CALL_DIR_PREFIX: &str = "call-";
/// 长驻 Worker 的临时目录用的前缀：和调用目录分开，看名字就知道是哪一类。
const WORKER_DIR_PREFIX: &str = "worker-";
/// Linux 上 sidecar、渠道连接器解包目录的前缀（另一个基目录，见 unpack.rs）。
const UNPACK_DIR_PREFIX: &str = "run-";
/// 子目录名里随机部分的长度。取短：脚本在临时目录里建 Unix 套接字时，路径上限只有一百出头字节。
const CALL_DIR_RANDOM_LEN: usize = 12;
/// 重名时换名字重试的次数（48 位随机数，正常一次就成）。
const CALL_DIR_ATTEMPTS: usize = 4;
const MOUNTINFO_PATH: &str = "/proc/self/mountinfo";

/// 调用临时目录放在哪；进程内一个（`SkillScriptService` 持有）。
#[derive(Debug)]
pub struct CallTempHome {
    place: Place,
    /// 残留清理每个进程只做一次：清的时候别的进程建不了调用目录（见 sweep.rs）。
    swept: Once,
}

#[derive(Debug)]
enum Place {
    SystemTemp,
    /// `None`：系统本机数据目录取不到。每次调用都失败，不回落到系统临时目录。
    Private(Option<PathBuf>),
}

impl CallTempHome {
    /// Linux 用 `private_base`（`storage::data_root::sandbox_tmp_base`），其他平台用系统临时目录。
    pub fn for_platform(private_base: Option<PathBuf>) -> Self {
        Self::at(if cfg!(target_os = "linux") {
            Place::Private(private_base)
        } else {
            Place::SystemTemp
        })
    }

    fn at(place: Place) -> Self {
        Self {
            place,
            swept: Once::new(),
        }
    }

    /// 测试用：哪个平台都放在系统临时目录下（不走 Linux 的本机应用目录）。
    #[cfg(test)]
    pub(super) fn in_system_temp() -> Self {
        Self::at(Place::SystemTemp)
    }

    /// 建本次调用的临时目录。`writable_root` 是这次调用的另一个可写根（对话的工作区），它就是基目录
    /// 或在基目录里面时不执行（[`keep_apart`]）。有磁盘读写，调用方放进阻塞线程。
    pub(super) fn create(&self, writable_root: &Path) -> Result<CallTemp, SkillScriptError> {
        let temp = match &self.place {
            Place::SystemTemp => tempfile::Builder::new()
                .prefix(SYSTEM_TEMP_PREFIX)
                .tempdir()
                .map(CallTemp::System)
                .map_err(|_| SkillScriptError::Execution),
            Place::Private(base) => {
                let base = base.as_deref().ok_or(SkillScriptError::Execution)?;
                // 读不到就不查：启动器对 `--shm-dir` 还会用 statfs 再查一遍。
                let mounts = std::fs::read_to_string(MOUNTINFO_PATH).ok();
                self.create_private(base, mounts.as_deref())
            }
        }?;
        keep_apart(temp, writable_root)
    }

    /// 在阻塞线程里 [`create`](Self::create)。
    pub(super) async fn create_off_thread(
        self: &Arc<Self>,
        writable_root: &Path,
    ) -> Result<CallTemp, SkillScriptError> {
        let home = Arc::clone(self);
        let writable_root = writable_root.to_path_buf();
        blocking(move || home.create(&writable_root)).await
    }

    fn create_private(
        &self,
        base: &Path,
        mounts: Option<&str>,
    ) -> Result<CallTemp, SkillScriptError> {
        create_private_dir(base, mounts, &self.swept, CALL_DIR_PREFIX)
    }
}

/// 在基目录下建一个带锁的 0700 目录：调用目录，或长驻 Worker 的临时目录，看 `prefix`。`swept` 记着
/// 调用方这一路在本进程里清过残留没有。
fn create_private_dir(
    base: &Path,
    mounts: Option<&str>,
    swept: &Once,
    prefix: &str,
) -> Result<CallTemp, SkillScriptError> {
    let base = prepare_base(base).map_err(|error| setup_failed("base", &error))?;
    let on_memory_fs = mounts
        .and_then(|content| mountinfo::fs_type_of(content, &base))
        .is_some_and(mountinfo::is_memory_fs);
    if on_memory_fs {
        return Err(SkillScriptError::SandboxTempOnMemoryFs);
    }
    swept.call_once(|| {
        sweep::remove_unused(&base);
    });
    new_private_dir(&base, prefix).map_err(|error| setup_failed("dir", &error))
}

/// 日志只记是哪一步和错误种类，不记路径（错误和日志里不出现绝对路径）。
fn setup_failed(step: &'static str, error: &io::Error) -> SkillScriptError {
    tracing::warn!(step, kind = ?error.kind(), "failed to prepare the sandbox temp directory");
    SkillScriptError::Execution
}

/// 一次调用的临时目录；丢弃时删除。长驻 Worker 的临时目录也是一个 `Private`（worker.rs）。
#[derive(Debug)]
pub(super) enum CallTemp {
    System(tempfile::TempDir),
    Private {
        path: PathBuf,
        /// 「这个目录有人在用」的标记，别的进程清残留时看它（in_use.rs）。删完目录才放掉。
        /// `None`：目录所在的文件系统不支持加锁，调用照常执行（清理的一方同样锁不上，不会删它）。
        _in_use: Option<DirLock>,
    },
}

impl CallTemp {
    pub(super) fn path(&self) -> &Path {
        match self {
            Self::System(dir) => dir.path(),
            Self::Private { path, .. } => path,
        }
    }

    /// 这个调用目录所在的基目录（已解析掉符号链接，见 `private_dir::prepare_base`）；系统临时目录下的没有。
    fn private_base(&self) -> Option<&Path> {
        match self {
            Self::System(_) => None,
            Self::Private { path, .. } => path.parent(),
        }
    }

    /// 这次调用只读、可执行的根（Skill 快照、运行时、解释器所在的目录）也不许和基目录叠在一起
    /// （[`apart::read_roots_apart`]）。要解析路径，放在阻塞线程里做。没过时调用方提前返回，目录由析构删。
    pub(super) async fn check_roots(
        &self,
        skill_root: &Path,
        runtime: &RuntimeCommand,
    ) -> Result<(), SkillScriptError> {
        let Some(base) = self.private_base().map(Path::to_path_buf) else {
            return Ok(());
        };
        let mut roots = vec![
            (apart::ROOT_SKILL, skill_root.to_path_buf()),
            (apart::ROOT_RUNTIME, runtime.runtime_root.clone()),
        ];
        let executable = runtime.executable_roots.iter();
        roots.extend(executable.map(|root| (apart::ROOT_EXECUTABLE, root.clone())));
        blocking(move || apart::read_roots_apart(&base, &roots)).await
    }

    /// 在阻塞线程里删掉：脚本可能留下很多临时文件。没走到这里的（提前返回、调用被取消）由析构删。
    pub(super) async fn remove_off_thread(self) {
        let removal = blocking(move || {
            drop(self);
            Ok(())
        });
        if removal.await.is_err() {
            tracing::warn!("sandbox temp directory was not removed on the blocking pool");
        }
    }
}

impl Drop for CallTemp {
    fn drop(&mut self) {
        let Self::Private { path, .. } = self else {
            return;
        };
        if let Err(error) = remove_tree(path) {
            // 留下的子目录由以后某个进程的残留清理收走。
            tracing::warn!(kind = ?error.kind(), "failed to remove a sandbox temp directory");
        }
    }
}

fn new_private_dir(base: &Path, prefix: &str) -> io::Result<CallTemp> {
    // 拿着基目录的共享锁建目录、给它上锁：别的进程清残留要基目录的独占锁，所以它看不到
    // 「刚建好、还没锁上」的目录。
    let _creating = in_use::settle("base", DirLock::shared(base).map(Some))?;
    let mut last = io::Error::from(io::ErrorKind::AlreadyExists);
    for _ in 0..CALL_DIR_ATTEMPTS {
        let path = base.join(dir_name(prefix));
        match make_private_dir(&path) {
            Ok(()) => {
                let lock = DirLock::try_exclusive(&path);
                return locked_call_dir(path, lock);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => last = error,
            Err(error) => return Err(error),
        }
    }
    Err(last)
}

/// 给刚建好的调用目录配上它的锁。加锁的结果怎么算见 [`in_use::settle`]；算失败时这次调用不执行，
/// 刚建的目录当场删掉：它还没交给调用方，没有别人替它删。
fn locked_call_dir(path: PathBuf, lock: io::Result<Option<DirLock>>) -> io::Result<CallTemp> {
    match in_use::settle("dir", lock) {
        Ok(in_use) => Ok(CallTemp::Private {
            path,
            _in_use: in_use,
        }),
        Err(error) => {
            if let Err(remove_error) = remove_tree(&path) {
                tracing::warn!(
                    kind = ?remove_error.kind(),
                    "a sandbox temp directory that could not be locked was not removed"
                );
            }
            Err(error)
        }
    }
}

fn dir_name(prefix: &str) -> String {
    let random = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}{}", &random[..CALL_DIR_RANDOM_LEN])
}

fn has_dir_name_shape(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix).is_some_and(|random| {
        random.len() == CALL_DIR_RANDOM_LEN && random.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn is_call_dir_name(name: &str) -> bool {
    has_dir_name_shape(name, CALL_DIR_PREFIX)
}

/// 清残留时认的名字：调用目录、长驻 Worker 的临时目录和辅助进程的解包目录。
fn is_temp_dir_name(name: &str) -> bool {
    let other = [WORKER_DIR_PREFIX, UNPACK_DIR_PREFIX];
    is_call_dir_name(name) || other.iter().any(|prefix| has_dir_name_shape(name, prefix))
}

#[cfg(test)]
mod overlap_tests;
#[cfg(test)]
mod tests;
