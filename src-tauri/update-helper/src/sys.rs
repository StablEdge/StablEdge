//! 「碰系统」的动作收在这里：起子进程、查磁盘、看别人的锁、取自己的锁、建随机名的目录、
//! 换文件访问的身份。
//!
//! 主流程（flow.rs）不直接调这些，经 [`System`] 这个接口调：真实实现是 [`RealSystem`]，单测
//! 用假的（test_support.rs），这样「哪一步失败时安装一次都没被调用」可以不用管理员身份测。
//! 路径的根收在 [`Layout`] 里，单测把它指到临时目录。
//!
//! 起子进程的规矩（每一个都一样）：程序写绝对路径，参数是数组，不经 shell；环境是新建的，
//! 不继承；标准输入接 `/dev/null`；输出接文件，不用管道。

use std::ffi::{CString, OsString};
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::constants::{
    ADMIN_CACHE_DIR, ADMIN_UPDATE_DIR, CHILD_LANG, CHILD_PATH, ENV_LANG, ENV_PATH, FILE_MODE,
    INSTALL_ROOT_DIR, LOCK_FILE, QUERY_TIMEOUT_SECS, ROOT_UID,
};
use crate::constants_cmd::{
    CHILD_CWD, QUERY_CAPTURE_NAME, QUERY_OUTPUT_MAX_BYTES, QUERY_POLL_MILLIS, STAGE_DIR_TEMPLATE,
};

/// 文件权限里「任何人可执行」的三位。
const ANY_EXEC_BITS: u32 = 0o111;

/// 小程序用到的路径的根，和这些目录应该归谁。生产值是 [`Layout::production`]。
#[derive(Debug, Clone)]
pub struct Layout {
    /// 管理员目录。
    pub admin_cache_dir: PathBuf,
    /// 管理员目录下放临时目录的地方。
    pub admin_update_dir: PathBuf,
    /// 小程序自己的锁文件。
    pub lock_file: PathBuf,
    /// 查安装目标盘的空闲空间时看的目录。
    pub install_root_dir: PathBuf,
    /// 管理员目录必须归这个 uid。
    pub admin_uid: u32,
}

impl Layout {
    pub fn production() -> Self {
        Self {
            admin_cache_dir: PathBuf::from(ADMIN_CACHE_DIR),
            admin_update_dir: PathBuf::from(ADMIN_UPDATE_DIR),
            lock_file: PathBuf::from(LOCK_FILE),
            install_root_dir: PathBuf::from(INSTALL_ROOT_DIR),
            admin_uid: ROOT_UID,
        }
    }
}

/// 一次查询的结果。只有标准输出：标准错误不看（签过名、没导入公钥的 rpm 会在那里多打一行
/// 警告，不算失败）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryOutput {
    /// 退出码；被信号结束时是 `None`。
    pub exit: Option<i32>,
    pub stdout: Vec<u8>,
}

/// 主流程要用的系统动作。
pub trait System {
    /// 清空本进程的环境变量，把文件创建掩码设成 `UMASK`。只在主流程开头调一次。
    fn scrub_environment(&self);

    /// 跑一条查询命令，最多等 `QUERY_TIMEOUT_SECS` 秒。起不来、超时（超时会结束它）返回 `None`。
    /// `scratch` 是放输出文件的目录（管理员目录里那个临时目录）。
    fn query(&self, program: &str, args: &[OsString], scratch: &Path) -> Option<QueryOutput>;

    /// 跑安装命令，一直等到它自己结束：不设超时、不杀进程（包管理器装到一半被杀比等着更糟）。
    /// 标准输出和标准错误都接到 `log`。返回退出码是不是 0；起不来、被信号结束都算不是。
    fn install(
        &self,
        program: &str,
        args: &[OsString],
        extra_env: &[(&str, &str)],
        log: &Path,
    ) -> bool;

    /// `dir` 所在的盘还能写多少字节。查不出来返回 `None`。
    fn free_bytes(&self, dir: &Path) -> Option<u64>;

    /// 有没有别的进程锁着这个文件。只查不取。文件不存在、打不开、查不出来都算没有：
    /// 这只是为了少让用户白等，真被占着时包管理器自己还会再拦一次。
    fn lock_is_held(&self, lock: &Path) -> bool;

    /// 这个路径上有没有可执行的普通文件。
    fn program_exists(&self, program: &str) -> bool;

    /// 从现在起，本线程按路径找文件、打开文件时按 `uid` 这个用户判权限，直到下一次调用。
    /// 只换内核里「文件系统用户」这一项，进程的其余身份不动（别人不会因此能给本进程发信号），
    /// 组也不动。确实换成了返回 `true`。
    fn set_file_identity(&self, uid: u32) -> bool;

    fn sleep(&self, duration: Duration);
}

/// 真实实现。
#[derive(Debug, Default)]
pub struct RealSystem;

fn base_command(program: &str, args: &[OsString]) -> Command {
    let mut command = Command::new(program);
    command
        .args(args)
        .env_clear()
        .env(ENV_PATH, CHILD_PATH)
        .env(ENV_LANG, CHILD_LANG)
        .current_dir(CHILD_CWD)
        .stdin(Stdio::null());
    command
}

impl System for RealSystem {
    fn scrub_environment(&self) {
        crate::identity::scrub_environment();
    }

    fn query(&self, program: &str, args: &[OsString], scratch: &Path) -> Option<QueryOutput> {
        let capture_path = scratch.join(QUERY_CAPTURE_NAME);
        let capture = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(FILE_MODE)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&capture_path)
            .ok()?;
        let mut child = base_command(program, args)
            .stdout(Stdio::from(capture))
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let deadline = Instant::now() + Duration::from_secs(QUERY_TIMEOUT_SECS);
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(QUERY_POLL_MILLIS));
                }
                // 超时，或者等不了：查询命令不改系统，结束它是安全的。
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        };
        let mut stdout = Vec::new();
        File::open(&capture_path)
            .ok()?
            .take(QUERY_OUTPUT_MAX_BYTES)
            .read_to_end(&mut stdout)
            .ok()?;
        Some(QueryOutput {
            exit: status.code(),
            stdout,
        })
    }

    fn install(
        &self,
        program: &str,
        args: &[OsString],
        extra_env: &[(&str, &str)],
        log: &Path,
    ) -> bool {
        let opened = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(FILE_MODE)
            .open(log);
        let Ok(out) = opened else {
            return false;
        };
        let Ok(err) = out.try_clone() else {
            return false;
        };
        let mut command = base_command(program, args);
        command
            .envs(extra_env.iter().copied())
            .stdout(Stdio::from(out))
            .stderr(Stdio::from(err));
        matches!(command.status(), Ok(status) if status.success())
    }

    fn free_bytes(&self, dir: &Path) -> Option<u64> {
        let c_path = CString::new(dir.as_os_str().as_bytes()).ok()?;
        let mut stats = std::mem::MaybeUninit::<libc::statvfs>::zeroed();
        // SAFETY: `c_path` 是以 NUL 结尾的有效字符串，`stats` 指向一块够大的可写内存。
        let rc = unsafe { libc::statvfs(c_path.as_ptr(), stats.as_mut_ptr()) };
        if rc != 0 {
            return None;
        }
        // SAFETY: statvfs 返回 0 时已经把整个结构填好。
        let stats = unsafe { stats.assume_init() };
        // 用「普通用户还能用的块数」，比管理员实际能用的少一点，宁可保守。
        stats.f_bavail.checked_mul(stats.f_frsize)
    }

    fn lock_is_held(&self, lock: &Path) -> bool {
        let opened = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(lock);
        let Ok(file) = opened else {
            return false;
        };
        // SAFETY: flock 是纯数据结构，全零是合法值。
        let mut probe: libc::flock = unsafe { std::mem::zeroed() };
        probe.l_type = libc::F_WRLCK as libc::c_short;
        probe.l_whence = libc::SEEK_SET as libc::c_short;
        // SAFETY: 描述符在 `file` 活着期间有效，`probe` 是可写的 flock 结构。F_GETLK 只问
        // 「我要是加写锁会被谁挡住」，不会真的加锁。
        let rc = unsafe {
            libc::fcntl(
                file.as_raw_fd(),
                libc::F_GETLK,
                std::ptr::addr_of_mut!(probe),
            )
        };
        rc == 0 && probe.l_type != libc::F_UNLCK as libc::c_short
    }

    fn program_exists(&self, program: &str) -> bool {
        std::fs::metadata(program)
            .map(|meta| meta.is_file() && meta.permissions().mode() & ANY_EXEC_BITS != 0)
            .unwrap_or(false)
    }

    fn set_file_identity(&self, uid: u32) -> bool {
        // 用 setfsuid。从 root 换成别人时，内核同时收走「无视文件权限」那几项特权，换回 root 时还回来，
        // 所以换过去以后是真的按那个用户判权限。只换「访问文件用的身份」这一项，进程别的身份不动，
        // 发起人不会因此能给小程序发信号。
        // 只对调用它的这一个线程起作用：「换、打开、换回」必须在同一个线程里连着做，别把打开挪到别的线程。
        // 它不报错，返回的总是调用之前的值：所以调两次，第二次拿到的就是现在的值。没有权限换、
        // 或者 uid 是内核不认的那个值（全 1）时，什么都不改，这里返回 `false`。
        // SAFETY: setfsuid 只有一个整数参数，只改本线程的文件系统用户，不碰内存。
        let _ = unsafe { libc::setfsuid(uid) };
        // SAFETY: 同上。
        let now = unsafe { libc::setfsuid(uid) };
        // 返回类型是有符号的，按位转回 uid（2^31 以上的 uid 读出来是负数）。
        now as libc::uid_t == uid
    }

    fn sleep(&self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

/// 小程序自己的锁：同一时间只跑一个。拿着它的值活着锁就在，丢掉（或进程结束）就放开。
/// 锁文件留着不删。
#[derive(Debug)]
pub struct RunLock {
    _file: File,
}

/// 取不到自己那把锁的两种情况。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunLockError {
    /// 已有一个在跑。
    Busy,
    /// 锁文件建不了或打不开。
    Unavailable,
}

/// 对锁文件取不等待的独占锁。
pub fn take_run_lock(path: &Path) -> Result<RunLock, RunLockError> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(FILE_MODE)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(|_| RunLockError::Unavailable)?;
    // SAFETY: 描述符在 `file` 活着期间有效。
    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if rc == 0 {
        return Ok(RunLock { _file: file });
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::EWOULDBLOCK) => Err(RunLockError::Busy),
        _ => Err(RunLockError::Unavailable),
    }
}

/// 在 `parent` 下建一个名字随机、只有属主能进的目录（系统的 mkdtemp，权限 700）。
pub fn make_private_dir(parent: &Path) -> Option<PathBuf> {
    let template = parent.join(STAGE_DIR_TEMPLATE);
    let mut bytes = CString::new(template.as_os_str().as_bytes())
        .ok()?
        .into_bytes_with_nul();
    // SAFETY: `bytes` 是以 NUL 结尾、可写的缓冲区，mkdtemp 只改写末尾的六个 X。
    let created = unsafe { libc::mkdtemp(bytes.as_mut_ptr().cast::<libc::c_char>()) };
    if created.is_null() {
        return None;
    }
    // 去掉结尾的 NUL。
    bytes.pop();
    Some(PathBuf::from(OsString::from_vec(bytes)))
}

#[cfg(test)]
#[path = "sys_identity_tests.rs"]
mod identity_tests;
#[cfg(test)]
#[path = "sys_tests.rs"]
mod tests;
