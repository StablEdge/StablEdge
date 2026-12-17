//! `--shm-dir`：沙箱里可写的 `/dev/shm` 从哪来，以及绑定之前对那个目录的检查。
//!
//! # 为什么这样做
//!
//! 多进程的锁、进程池、命名共享内存都要往 `/dev/shm` 里建文件（glibc 的 `sem_open`、
//! `shm_open` 用的是这个目录）。宿主的 `/dev/shm` 不能给沙箱：那是各程序共用的，等于在
//! 沙箱上开一个和外面互通的口子。bwrap 的 `--dev` 建出的 `/dev/shm` 也不能放行：它在内存
//! 文件系统上，往里写的内容算内存，却不受 RLIMIT_AS / RLIMIT_DATA 约束，目标程序写文件
//! 就能绕过内存上限。
//!
//! 所以由调用方（宿主）每次调用单独建一个**磁盘上的空目录**，用 `--shm-dir` 交给启动器：
//! 启动器把它绑到沙箱里的 `/dev/shm`，内层按「可读写、不可执行」放行。写进去的内容落在
//! 磁盘上，和工作目录里的文件一样占磁盘、不占内存上限之外的内存。目录由调用方建、由调用方
//! 在这次调用结束后删，启动器不建也不删（它在 exec 之后就不存在了）。
//!
//! 不给 `--shm-dir` 时沙箱里没有可写的 `/dev/shm`，和加这个选项之前完全一样。
//!
//! 这个做法不看 bubblewrap 版本：只用到 `--bind`，各版本都有。
//!
//! # 绑定前检查什么
//!
//! | 检查 | 不通过说明什么 |
//! |---|---|
//! | 是目录，且本身不是符号链接 | 调用方给错了路径 |
//! | 不在内存文件系统上（tmpfs、ramfs、hugetlbfs） | 「内容落在磁盘上」不成立，等于没有上限地放行内存 |
//! | 是空的 | 目录被两次调用共用了：上一次留下的锁和共享内存会被这一次读到 |
//!
//! 第二项防的是一种很容易踩到的情形：有的发行版把 `/tmp` 做成 tmpfs，调用方要是把每次调用
//! 的临时目录放在 `/tmp` 下，这个选项就悄悄变成了「不设上限的内存盘」。这时直接失败
//! （`SBX_SHM_DIR_INVALID`），让调用方换一个磁盘上的位置。
//!
//! 检查做不到的事，写明以免误以为有保证：
//!
//! - 只认上面三种文件系统。别的建在内存上的情形认不出来，例如上层放在 tmpfs 里的
//!   overlayfs（从安装介质直接启动的系统）。
//! - 检查和绑定之间有时间差。调用方自己在这期间换掉目录不在防护范围内：目录是它给的，
//!   它本来就能给任何目录。
//! - 不限制磁盘用量。目标程序往 `/dev/shm` 写和往工作目录写一样，能写到磁盘满为止。
//!
//! 承诺支持的系统里实际跑没跑通（锁、进程池、命名共享内存）以端到端测试为准，见
//! tests/run_e2e_shm.rs。

use std::ffi::CString;
use std::fs;
use std::io;
use std::mem::MaybeUninit;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use crate::error::SbxError;

/// 沙箱里共享内存目录的位置。
pub const SHM_PATH: &str = "/dev/shm";

/// 内容放在内存里的文件系统：`statfs` 的 `f_type` 和名字。数值出自内核的
/// `include/uapi/linux/magic.h`（`TMPFS_MAGIC`、`RAMFS_MAGIC`、`HUGETLBFS_MAGIC`）。
const MEMORY_FILESYSTEMS: [(i64, &str); 3] = [
    (0x0102_1994, "tmpfs"),
    (0x8584_58f6, "ramfs"),
    (0x9584_58f6, "hugetlbfs"),
];

/// `f_type` 是内存文件系统时返回它的名字（纯函数）。
fn memory_filesystem(f_type: i64) -> Option<&'static str> {
    MEMORY_FILESYSTEMS
        .iter()
        .find(|(magic, _)| *magic == f_type)
        .map(|(_, name)| *name)
}

/// `path` 所在文件系统的类型（`statfs` 的 `f_type`）。
fn filesystem_type(path: &Path) -> io::Result<i64> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "路径含 NUL 字节"))?;
    let mut buf = MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: c_path 是以 NUL 结尾的有效字符串，buf 指向一块大小正确、可写的内存；
    // statfs 只写这块内存。
    let rc = unsafe { libc::statfs(c_path.as_ptr(), buf.as_mut_ptr()) };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: statfs 返回 0 时已经把整个结构体填好。
    let stat = unsafe { buf.assume_init() };
    Ok(stat.f_type)
}

/// 「查不了」的统一说法。查不了就按不能用处理，不当作通过。
fn cannot(action: &str, dir: &Path, err: &io::Error) -> SbxError {
    let shown = dir.display();
    SbxError::ShmDirInvalid(format!("--shm-dir 的目录 {shown} {action}失败：{err}"))
}

/// `run` 用：绑定之前检查 `--shm-dir` 给的目录（查什么、为什么见文件头）。
/// 路径的写法（绝对路径、不在保留挂载点里、和 `--rx` 不重叠）已经由 run_args.rs 查过。
pub fn check(dir: &Path) -> Result<(), SbxError> {
    let shown = dir.display();
    // 用 symlink_metadata：路径本身是符号链接时不跟过去。
    let meta = fs::symlink_metadata(dir).map_err(|err| cannot("检查", dir, &err))?;
    if !meta.file_type().is_dir() {
        let msg = format!("--shm-dir 必须是目录，且本身不能是符号链接：{shown}");
        return Err(SbxError::ShmDirInvalid(msg));
    }
    let f_type = filesystem_type(dir).map_err(|err| cannot("查询文件系统类型", dir, &err))?;
    if let Some(name) = memory_filesystem(f_type) {
        let msg = format!(
            "--shm-dir 的目录 {shown} 在内存文件系统 {name} 上，写进去的内容占内存且不受内存上限约束，\
             请换一个磁盘上的目录"
        );
        return Err(SbxError::ShmDirInvalid(msg));
    }
    let mut entries = fs::read_dir(dir).map_err(|err| cannot("列出", dir, &err))?;
    if let Some(entry) = entries.next() {
        let entry = entry.map_err(|err| cannot("列出", dir, &err))?;
        let found = entry.file_name();
        let found = found.to_string_lossy();
        let msg = format!("--shm-dir 必须是空目录，{shown} 里已经有 {found}");
        return Err(SbxError::ShmDirInvalid(msg));
    }
    Ok(())
}

#[cfg(test)]
#[path = "shm_dir_tests.rs"]
mod tests;
