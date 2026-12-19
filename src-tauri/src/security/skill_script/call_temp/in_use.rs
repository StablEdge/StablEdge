//! 目录上的建议锁（`flock`），用来分清「别的进程正在用的调用目录」和「以前的进程留下的」。
//!
//! 同一个本机应用目录不止一个进程用：点 `stabledge://` 链接会先起第二个宿主进程，命令行版、TUI 版
//! 和图形版同时开着是正常用法，dev 构建和安装版也可能共用目录。清残留的进程不能删到别的进程正在
//! 执行的脚本的 `HOME`。
//!
//! 做法：宿主在调用期间一直拿着调用目录上的独占锁；清理的一方对每个调用目录试锁，拿不到就是有人
//! 在用，跳过。锁跟着打开的描述符走，进程不管怎么死，内核都会放掉，所以不用记 PID（PID 会被重用），
//! 也不用看目录有多旧（休眠、改系统时间都会让「旧」失真）。
//!
//! 锁加在目录自己的描述符上，不另放锁文件：目录里的东西脚本都能删能改；放在目录旁边又多一类要清
//! 的残留。描述符是标准库打开的，带 `O_CLOEXEC`，启动器和沙箱里的进程继承不到。
//!
//! 放锁不一定是 `drop` 的那一刻。锁挂在打开的文件上，不在描述符上：本进程别的线程正好在起子进程时，
//! 子进程换成新程序之前手里有这个描述符的副本（换的时候才被 `O_CLOEXEC` 关掉），锁要等那份副本也关了
//! 才放。平时这段极短（起一个小程序时量到过不到 1 毫秒）。所以「放了锁马上再试锁」可能看到还有人拿着。这里没有哪一处
//! 靠「放了马上拿得到」：基目录上的两种锁都是等到拿到为止，多等这一小会儿；试锁的两处，清理的一方
//! 拿不到就跳过，建的一方试的是刚建出来、从没被锁过的目录，没有副本。反过来锁不会提前放：关掉一份
//! 副本不解锁。
//!
//! 「建好目录」到「锁上」之间有空档，由基目录上的锁挡住：建的一方拿共享锁，挑残留的一方拿独占锁。
//!
//! 锁只管清理，不管隔离。加锁的结果，两边各自怎么算：
//!
//! | 加锁的结果 | 建目录的一方（[`settle`]） | 清理的一方（sweep.rs） |
//! |---|---|---|
//! | 锁上了 | 照常执行，调用期间一直拿着 | 是残留，删 |
//! | 别人正拿着 | 这次调用失败，刚建的目录删掉 | 有人在用，不删 |
//! | 文件系统加不了锁（[`is_unsupported`]） | 照常执行，记日志 | 不删 |
//! | 其他任何错误（描述符用完、读写出错等） | 这次调用失败，刚建的目录删掉；重试即可 | 不删 |
//!
//! 文件系统加不了锁时两边都锁不上，残留没人清，但也不会误删。其他错误不能照常执行：建的一方没锁上、
//! 别的进程的清理却锁得上，正在跑的脚本的 `HOME` 会被删掉。
//!
//! 「加不了锁」按错误码认：`ENOSYS`、`EOPNOTSUPP`、`ENOLCK`。`ENOLCK` 是网络文件系统上锁服务不可用时
//! 的报法，所以算在里面；flock(2) 手册写它也可以是内核一时分不出锁记录的内存，真是那样时上面说的
//! 误删仍可能发生，这一种没挡。
//!
//! 只有 Unix 上真加锁。其他平台正式路径用系统临时目录，这里的私有目录只在单元测试里出现，
//! 而且那边打不开目录的句柄，所以什么都不做。

use std::io;
use std::path::Path;

/// Linux 上表示「这个文件系统加不了锁」的错误码（取值见 errno(3)，x86_64）。标准库把前两个归成
/// `ErrorKind::Unsupported`，`ENOLCK` 没有对应的种类，所以在 Linux 上按错误码再认一遍。
#[cfg(target_os = "linux")]
const ENOSYS: i32 = 38;
#[cfg(target_os = "linux")]
const EOPNOTSUPP: i32 = 95;
#[cfg(target_os = "linux")]
const ENOLCK: i32 = 37;
#[cfg(target_os = "linux")]
const UNSUPPORTED_ERRNOS: [i32; 3] = [ENOSYS, EOPNOTSUPP, ENOLCK];

/// 这个加锁错误是不是「文件系统加不了锁」。
fn is_unsupported(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::Unsupported || is_unsupported_errno(error.raw_os_error())
}

#[cfg(target_os = "linux")]
fn is_unsupported_errno(errno: Option<i32>) -> bool {
    errno.is_some_and(|errno| UNSUPPORTED_ERRNOS.contains(&errno))
}

#[cfg(not(target_os = "linux"))]
fn is_unsupported_errno(_errno: Option<i32>) -> bool {
    false
}

/// 建目录的一方拿到加锁结果后怎么算（模块说明里那张表的中间一列）。`Ok(None)`：文件系统加不了锁，
/// 照常执行。`Err`：这次调用不执行。日志只记是哪一步和错误种类。
pub(super) fn settle(
    step: &'static str,
    lock: io::Result<Option<DirLock>>,
) -> io::Result<Option<DirLock>> {
    match lock {
        Ok(Some(lock)) => Ok(Some(lock)),
        Ok(None) => {
            tracing::warn!(
                step,
                "a new sandbox temp directory is locked by someone else"
            );
            Err(io::ErrorKind::WouldBlock.into())
        }
        Err(error) if is_unsupported(&error) => {
            tracing::warn!(
                step,
                kind = ?error.kind(),
                "this filesystem cannot lock sandbox temp directories; running without the lock"
            );
            Ok(None)
        }
        Err(error) => {
            tracing::warn!(step, kind = ?error.kind(), "failed to lock a sandbox temp directory");
            Err(error)
        }
    }
}

/// 拿着期间目录上有锁；丢弃时放掉。
///
/// 可见范围和 `CallTemp` 一样宽（它的一个字段是这个类型，窄了编译器报 `private_interfaces`）；
/// 这个模块本身只对 call_temp 可见，外面仍然建不出也用不了它。
#[derive(Debug)]
pub(in crate::security::skill_script) struct DirLock {
    /// 只为拿着锁，不读不写。
    #[cfg(unix)]
    _held: std::fs::File,
}

#[cfg(unix)]
impl DirLock {
    /// 共享锁，等到拿到为止。建调用目录的一方用它锁基目录。
    pub(super) fn shared(dir: &Path) -> io::Result<Self> {
        let held = std::fs::File::open(dir)?;
        held.lock_shared()?;
        Ok(Self { _held: held })
    }

    /// 独占锁，等到拿到为止。挑残留的一方用它锁基目录。
    pub(super) fn exclusive(dir: &Path) -> io::Result<Self> {
        let held = std::fs::File::open(dir)?;
        held.lock()?;
        Ok(Self { _held: held })
    }

    /// 试拿独占锁，不等。`Ok(None)`：别的描述符正拿着，也就是目录有人在用。
    pub(super) fn try_exclusive(dir: &Path) -> io::Result<Option<Self>> {
        let held = std::fs::File::open(dir)?;
        match held.try_lock() {
            Ok(()) => Ok(Some(Self { _held: held })),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => Err(error),
        }
    }
}

#[cfg(not(unix))]
impl DirLock {
    pub(super) fn shared(_dir: &Path) -> io::Result<Self> {
        Ok(Self {})
    }

    pub(super) fn exclusive(_dir: &Path) -> io::Result<Self> {
        Ok(Self {})
    }

    pub(super) fn try_exclusive(_dir: &Path) -> io::Result<Option<Self>> {
        Ok(Some(Self {}))
    }
}

#[cfg(test)]
mod tests;
