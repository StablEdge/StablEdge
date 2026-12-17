//! `run` 子命令的端到端测试（三）：`--shm-dir`（沙箱里可写的 `/dev/shm`）和
//! `--disable-userns`。运行前提和方式与 run_e2e.rs 相同（被测二进制从
//! STABLEDGE_SBX_E2E_BIN 读，全部用例默认忽略）：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e_shm -- --ignored --nocapture
//! ```
//!
//! `--shm-dir` 的用例要求测试临时目录在磁盘上：启动器拒绝内存文件系统上的目录。`/tmp` 是
//! tmpfs 的系统上，运行前把 TMPDIR 设到一个磁盘目录（同样不能在家目录下）。不满足时用例
//! 明确失败并说明原因，不悄悄跳过。
//!
//! 「一次调用结束后目录被清掉」是宿主的事，不在这里验：这里的目录由测试自己的临时目录
//! 一并删除。用例只读宿主的 /dev/shm，不往里写。
//!
//! 有没有 numpy 不影响通过与否：有就多验一段，结果打印成一行 `numpy=ok` / `numpy=absent`
//! （加 `--nocapture` 才看得到），报结果时照这一行说。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::Duration;

use support::e2e::*;
use support::*;

const STAT: &str = "/usr/bin/stat";
const HOST_SHM: &str = "/dev/shm";
const GIB: u64 = 1 << 30;
/// 「映射仍受地址空间上限约束」用例：上限，和比它大的一块共享内存。
const AS_LIMIT: u64 = GIB;
const OVERSIZED_BLOCK: u64 = 2 * GIB;

/// `linux/nsfs.h`：`#define NS_GET_PARENT _IO(0xb7, 0x2)`，取父 user namespace。
const NS_GET_PARENT: libc::c_ulong = 0xb702;
/// 往上找父 namespace 的层数上限（内核最多允许嵌套 32 层）。
const MAX_USERNS_DEPTH: usize = 32;

fn require_e2e() {
    let _ = e2e_bin();
    require(BWRAP);
    require(PYTHON);
    assert_eq!(
        probe_value(&e2e_bin(), "usable"),
        "yes",
        "被测二进制的 probe 应报可用"
    );
}

/// 用 coreutils 的 `stat -f` 问文件系统类型（不经过被测代码）。
fn filesystem_name(dir: &Path) -> String {
    require(STAT);
    let out = Command::new(STAT)
        .args(["-f", "-c", "%T"])
        .arg(dir)
        .output()
        .expect("执行 stat 失败");
    assert!(out.status.success(), "stat -f 应成功");
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// 一个测试环境，外加一个准备交给 `--shm-dir` 的空目录（和 `work` 平级，不在任何 `--rw` 里）。
struct ShmEnv {
    env: E2eEnv,
    shm: PathBuf,
}

impl ShmEnv {
    fn new(tag: &str) -> Self {
        let env = E2eEnv::new(tag);
        let shm = env.tmp().subdir("shm");
        let name = filesystem_name(&shm);
        assert!(
            !matches!(name.as_str(), "tmpfs" | "ramfs" | "hugetlbfs"),
            "测试临时目录在内存文件系统 {name} 上（{}），请把 TMPDIR 设到磁盘上的目录",
            shm.display()
        );
        ShmEnv { env, shm }
    }

    fn run(&self, extra: &[&OsStr], args: &[&str]) -> Output {
        let mut rules = vec![OsStr::new("--shm-dir"), self.shm.as_os_str()];
        rules.extend_from_slice(extra);
        self.env.run(rules, PYTHON, args)
    }
}

const SHM_BASICS: &str = r#"
import os, subprocess, sys
name, host_dir = sys.argv[1], sys.argv[2]
shm = '/dev/shm'
if os.path.exists(host_dir):
    sys.exit('the host directory should only show up as /dev/shm')
found = os.listdir(shm)
if found:
    sys.exit('/dev/shm should start empty, found %r' % (found,))
fd = os.open(os.path.join(shm, name), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
os.write(fd, b'sbx')
os.close(fd)
exe = os.path.join(shm, 'true')
with open('/usr/bin/true', 'rb') as src:
    data = src.read()
fd = os.open(exe, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o755)
os.write(fd, data)
os.close(fd)
try:
    subprocess.run([exe])
    sys.exit('exec from /dev/shm should be denied')
except PermissionError:
    pass
os.unlink(exe)
"#;

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn shm_dir_is_the_sandbox_dev_shm() {
    require_e2e();
    require(TRUE);
    let env = ShmEnv::new("e2e-shm");
    let name = format!("stabledge-sbx-e2e-{}", std::process::id());
    let host_dir = env.shm.to_str().expect("测试路径应是 UTF-8");
    // 脚本里顺带确认：那个目录没有按原路径出现在沙箱里，只在 /dev/shm 这一处。
    let out = env.run(&[], &["-c", SHM_BASICS, name.as_str(), host_dir]);
    assert_success(&out, "沙箱里的 /dev/shm 应是空的、可写、不可执行");

    // 写进沙箱里 /dev/shm 的内容落在 --shm-dir 给的那个磁盘目录里，不在宿主的 /dev/shm 里。
    let written = fs::read(env.shm.join(&name)).expect("宿主目录里应有沙箱写的文件");
    assert_eq!(written, b"sbx");
    assert!(
        !Path::new(HOST_SHM).join(&name).exists(),
        "沙箱里写的文件不应出现在宿主的 /dev/shm"
    );
    // 用过的目录不能再用：下一次调用要换一个新的空目录。
    let out = env.run(&[], &["-c", "pass"]);
    assert_failure(&out, 125, "SBX_SHM_DIR_INVALID");
}

const NO_SHM: &str = r#"
import multiprocessing as mp, os, sys
try:
    os.close(os.open('/dev/shm/x', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    sys.exit('/dev/shm should not be writable without --shm-dir')
except OSError:
    pass
try:
    mp.Lock()
    sys.exit('Lock should not work without a writable /dev/shm')
except (OSError, ImportError):
    pass
"#;

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn without_shm_dir_there_is_no_writable_dev_shm() {
    require_e2e();
    let env = E2eEnv::new("e2e-no-shm");
    let out = env.run(NO_EXTRA, PYTHON, &["-c", NO_SHM]);
    assert_success(
        &out,
        "不给 --shm-dir 时 /dev/shm 不可写，多进程的锁应明确失败",
    );
}

const LOCKS_POOLS_AND_SHARED_MEMORY: &str = r#"
import multiprocessing as mp, sys
from multiprocessing import shared_memory

def square(x):
    return x * x

def read_head(name):
    block = shared_memory.SharedMemory(name=name)
    try:
        return bytes(block.buf[:4])
    finally:
        block.close()

if __name__ == '__main__':
    # 明确用 fork：较新的 Python 默认换成了 forkserver，那是另一套依赖。
    mp.set_start_method('fork')
    lock = mp.Lock()
    with lock:
        pass
    with mp.Pool(2) as pool:
        got = pool.map(square, range(8))
        if got != [x * x for x in range(8)]:
            sys.exit('unexpected pool result: %r' % (got,))
        block = shared_memory.SharedMemory(create=True, size=1 << 20)
        try:
            block.buf[:4] = b'sbx!'
            seen = pool.apply(read_head, (block.name,))
        finally:
            block.close()
            block.unlink()
    if seen != b'sbx!':
        sys.exit('a pool worker saw %r in the shared block' % (seen,))
    try:
        import numpy
    except ImportError:
        print('numpy=absent')
        sys.exit(0)
    block = shared_memory.SharedMemory(create=True, size=8 * 1024)
    try:
        array = numpy.ndarray((1024,), dtype=numpy.int64, buffer=block.buf)
        array[:] = 7
        total = int(array.sum())
        del array
    finally:
        block.close()
        block.unlink()
    if total != 7 * 1024:
        sys.exit('unexpected numpy sum: %r' % (total,))
    print('numpy=ok')
"#;

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn locks_pools_and_named_shared_memory_work() {
    require_e2e();
    let env = ShmEnv::new("e2e-shm-mp");
    let out = env.run(&[], &["-c", LOCKS_POOLS_AND_SHARED_MEMORY]);
    assert_success(
        &out,
        "给了 --shm-dir 时多进程的锁、进程池、命名共享内存应能用",
    );
    let stdout = stdout_text(&out);
    let numpy = stdout.trim();
    assert!(
        numpy == "numpy=ok" || numpy == "numpy=absent",
        "应打印 numpy 那一行，实际：{stdout:?}"
    );
    eprintln!("locks_pools_and_named_shared_memory_work: {numpy}");
}

const OVERSIZED_SHARED_BLOCK: &str = r#"
import sys
from multiprocessing import shared_memory
size = int(sys.argv[1])
small = shared_memory.SharedMemory(create=True, size=1 << 20)
small.close()
small.unlink()
try:
    block = shared_memory.SharedMemory(create=True, size=size)
except (OSError, MemoryError):
    sys.exit(0)
block.close()
block.unlink()
sys.exit('a %d byte shared block fit under the address space limit' % size)
"#;

/// 共享内存要映射进进程才用得上，映射算在地址空间里，所以 `--rlimit-as` 照样管得住它；
/// 文件本身在磁盘上。两样加起来，`/dev/shm` 不是绕过内存上限的口子。
#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn shared_memory_mapping_is_bound_by_rlimit_as() {
    require_e2e();
    let env = ShmEnv::new("e2e-shm-as");
    let limit = AS_LIMIT.to_string();
    let size = OVERSIZED_BLOCK.to_string();
    let out = env.run(
        &[OsStr::new("--rlimit-as"), OsStr::new(&limit)],
        &["-c", OVERSIZED_SHARED_BLOCK, size.as_str()],
    );
    assert_success(&out, "小块共享内存应能建，超过地址空间上限的那块应建不出来");
}

/// 从宿主看，`pid` 所在的 user namespace 在测试进程的 user namespace 下面第几层。
fn user_ns_depth(pid: i32) -> usize {
    let own = fs::metadata("/proc/self/ns/user")
        .expect("读自己的 user namespace")
        .ino();
    let mut ns = File::open(format!("/proc/{pid}/ns/user"))
        .unwrap_or_else(|err| panic!("打不开进程 {pid} 的 user namespace：{err}"));
    for depth in 0..=MAX_USERNS_DEPTH {
        if ns.metadata().expect("fstat namespace").ino() == own {
            return depth;
        }
        // SAFETY: NS_GET_PARENT 不带参数，只返回一个新的文件描述符；ns 在调用期间有效。
        let fd = unsafe { libc::ioctl(ns.as_raw_fd(), NS_GET_PARENT) };
        assert!(
            fd >= 0,
            "NS_GET_PARENT 失败：{}",
            io::Error::last_os_error()
        );
        // SAFETY: fd 是上面 ioctl 刚返回的、只归这里所有的描述符。
        ns = unsafe { File::from_raw_fd(fd) };
    }
    panic!("往上找了 {MAX_USERNS_DEPTH} 层还没到测试进程自己的 user namespace");
}

/// 按 probe 报的版本和安装方式，单独算一遍「该不该有 --disable-userns」。
fn expect_disable_userns() -> bool {
    let bin = e2e_bin();
    version_at_least(&probe_value(&bin, "bwrap_version"), 0, 8)
        && probe_value(&bin, "bwrap_setuid") == "no"
}

/// `--disable-userns` 的做法是把 user namespace 数量上限设成 1，再进一层 user namespace。
/// 沙箱里试不出这道限制（内层 seccomp 先一步拒绝了），所以从宿主看层数：多出来的那一层
/// 就是它留下的痕迹。「上限确实是 1」要另外用不经过内层的 bwrap 手工验，不在这里。
#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn sandbox_sits_one_user_namespace_deeper_with_disable_userns() {
    require_e2e();
    require(SLEEP);
    let env = E2eEnv::new("e2e-userns-depth");
    let child = env
        .command(NO_EXTRA, SLEEP, &["300"])
        .spawn()
        .expect("启动被测 stabledge-sandbox 失败");
    let sandbox = KillOnDrop(child);
    let root = i32::try_from(sandbox.0.id()).expect("pid 应放得进 i32");

    let mut target = None;
    let started = wait_until(Duration::from_secs(10), || {
        target = descendants(root)
            .into_iter()
            .find(|pid| argv0(*pid).as_deref() == Some(SLEEP));
        target.is_some()
    });
    assert!(started, "10 秒内没看到沙箱里的 sleep");
    let depth = user_ns_depth(target.expect("上面已确认找到"));
    drop(sandbox);

    if expect_disable_userns() {
        assert!(
            depth >= 2,
            "有 --disable-userns 时沙箱应至少在第 2 层 user namespace，实际第 {depth} 层"
        );
    } else {
        assert!(
            depth >= 1,
            "沙箱应在自己的 user namespace 里，实际第 {depth} 层"
        );
    }
}
