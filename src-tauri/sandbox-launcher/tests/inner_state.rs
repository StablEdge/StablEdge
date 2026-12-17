//! `inner` 子命令的集成测试（四）：目标程序启动时的进程状态（信号、no_new_privs、
//! seccomp 过滤器个数）、单文件只读规则、内存和进程数上限。
//!
//! 进程状态从目标程序自己的 /proc/self/status 读：让沙箱里的 cat 打印它，测试进程解析。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::fs::{self, OpenOptions};
use std::io;
use std::mem::MaybeUninit;
use std::os::unix::process::CommandExt;
use std::process::Command;
use std::ptr;

use support::*;

const PROC_STATUS: &str = "/proc/self/status";
/// /proc/<pid>/status 里信号掩码字段是十六进制。
const MASK_RADIX: u32 = 16;
/// NoNewPrivs 字段：1 表示已设置 no_new_privs。
const NO_NEW_PRIVS_SET: u64 = 1;
/// inner 自己安装的 seccomp 过滤器个数（见 seccomp_install.rs）：x32 守卫、
/// clone3 → ENOSYS、拒绝名单 → EPERM。
const INNER_SECCOMP_FILTERS: u64 = 3;
const GIB: u64 = 1 << 30;
/// `--rlimit-as` 的值，和比它大的一次分配。
const AS_LIMIT: u64 = GIB;
const OVERSIZED_ALLOC: u64 = 2 * GIB;
/// 单独用 inner 时 RLIMIT_NPROC 按整个用户计数：测试进程自己就占一个，
/// 上限给 1 时沙箱里的 fork 必然超限。
const NPROC_LIMIT: &str = "1";
const ROOT_UID: libc::uid_t = 0;
/// `--ro` 文件的原始内容，和截断用例要截到的长度。
const RO_CONTENT: &str = "sbx-ro-file";
const TRUNCATE_TO: u64 = 0;
/// Landlock 从第 3 代（内核 6.2）起才管得住 truncate(2)。
const LANDLOCK_ABI_WITH_TRUNCATE: libc::c_long = 3;
/// landlock_create_ruleset 的标志：不建规则集，只查询内核支持到第几代（linux/landlock.h）。
const LANDLOCK_CREATE_RULESET_VERSION: libc::c_long = 1;

/// 内核支持的 Landlock 代数。查不到（内核没开 Landlock）时让测试直接失败。
fn landlock_abi() -> libc::c_long {
    // SAFETY: 带版本查询标志时内核不读用户态内存，属性指针给空、长度给 0 正是它要求的传法。
    let abi = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            ptr::null::<libc::c_void>(),
            0_usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    assert!(
        abi >= 1,
        "查询 Landlock 代数失败：{}",
        io::Error::last_os_error()
    );
    abi
}

/// 信号 `sig` 在 /proc 信号掩码里对应的位：信号 n 是第 n-1 位。
fn signal_bit(sig: i32) -> u64 {
    let index = u32::try_from(sig - 1).expect("信号编号从 1 开始");
    1u64 << index
}

/// 取 `名字:\t值` 一行的值。按「名字后紧跟冒号」匹配，Seccomp 不会误配到 Seccomp_filters。
fn status_field<'a>(status: &'a str, name: &str) -> &'a str {
    status
        .lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix(':'))
        .map(str::trim)
        .unwrap_or_else(|| panic!("status 里没有 {name} 字段：\n{status}"))
}

fn hex_field(status: &str, name: &str) -> u64 {
    let raw = status_field(status, name);
    u64::from_str_radix(raw, MASK_RADIX).unwrap_or_else(|_| panic!("{name} 不是十六进制：{raw}"))
}

fn number_field(status: &str, name: &str) -> u64 {
    let raw = status_field(status, name);
    raw.parse()
        .unwrap_or_else(|_| panic!("{name} 不是十进制数：{raw}"))
}

/// 运行一条会打印 /proc/self/status 的命令，返回打印内容。
fn status_of(mut cmd: Command, what: &str) -> String {
    let out = cmd.output().expect("启动命令失败");
    assert_success(&out, what);
    stdout_text(&out)
}

/// 让子进程在 exec 前屏蔽 SIGUSR1、忽略 SIGPIPE，模拟调用方（例如带信号处理库的
/// 宿主进程）留下的状态。必须在 pre_exec 里做：std 的 Command 在调用 pre_exec 回调
/// 之前会自己把信号掩码清空、把 SIGPIPE 恢复为默认，在测试进程里设了也传不过去。
fn dirty_signal_state(cmd: &mut Command) {
    // SAFETY: pre_exec 回调运行在 fork 之后、exec 之前的子进程里，只调用 POSIX 列为
    // 异步信号安全的 sigemptyset / sigaddset / sigprocmask / signal；set 是回调栈上的
    // 局部变量，先由 sigemptyset 初始化再交给后两个函数读。
    unsafe {
        cmd.pre_exec(|| {
            let mut set = MaybeUninit::<libc::sigset_t>::uninit();
            if libc::sigemptyset(set.as_mut_ptr()) != 0
                || libc::sigaddset(set.as_mut_ptr(), libc::SIGUSR1) != 0
                || libc::sigprocmask(libc::SIG_BLOCK, set.as_ptr(), ptr::null_mut()) != 0
            {
                return Err(io::Error::last_os_error());
            }
            if libc::signal(libc::SIGPIPE, libc::SIG_IGN) == libc::SIG_ERR {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[test]
fn signal_state_is_reset_before_exec() {
    require(CAT);
    let pipe = signal_bit(libc::SIGPIPE);
    let usr1 = signal_bit(libc::SIGUSR1);

    // 对照组：不经启动器时 cat 继承了被改过的状态，证明测试本身看得到这两个位。
    let mut direct = Command::new(CAT);
    direct.arg(PROC_STATUS);
    dirty_signal_state(&mut direct);
    let status = status_of(direct, "对照组 cat");
    assert_ne!(
        hex_field(&status, "SigIgn") & pipe,
        0,
        "对照组应忽略 SIGPIPE"
    );
    assert_ne!(
        hex_field(&status, "SigBlk") & usr1,
        0,
        "对照组应屏蔽 SIGUSR1"
    );

    let mut cmd = sandbox_cmd(NO_EXTRA, CAT, &[PROC_STATUS]);
    dirty_signal_state(&mut cmd);
    let status = status_of(cmd, "沙箱里的 cat");
    assert_eq!(
        hex_field(&status, "SigIgn") & pipe,
        0,
        "目标程序启动时 SIGPIPE 应是默认处理"
    );
    assert_eq!(
        hex_field(&status, "SigBlk"),
        0,
        "目标程序启动时信号掩码应为空"
    );
}

#[test]
fn no_new_privs_and_seccomp_filters_are_set() {
    require(CAT);
    // 测试进程自己可能已带过滤器（例如跑在容器里），目标程序会全部继承，所以按差值比。
    // Seccomp_filters 字段是内核 5.9 加的，更老的内核上这里会明确失败。
    let own = fs::read_to_string(PROC_STATUS).expect("读测试进程自身的 status");
    let own_filters = number_field(&own, "Seccomp_filters");

    let status = status_of(sandbox_cmd(NO_EXTRA, CAT, &[PROC_STATUS]), "沙箱里的 cat");
    assert_eq!(number_field(&status, "NoNewPrivs"), NO_NEW_PRIVS_SET);
    assert_eq!(
        number_field(&status, "Seccomp"),
        u64::from(libc::SECCOMP_MODE_FILTER)
    );
    assert_eq!(
        number_field(&status, "Seccomp_filters"),
        own_filters + INNER_SECCOMP_FILTERS,
        "目标程序应比测试进程多出 inner 装的过滤器"
    );
}

#[test]
fn ro_file_cannot_be_truncated_or_rewritten() {
    require(PYTHON);
    let tmp = TempDir::new("ro-file");
    let file = tmp.path().join("data.txt");
    fs::write(&file, RO_CONTENT).expect("写文件");
    // 前提：测试进程自己能写这个文件，下面的 PermissionError 只能来自 Landlock，
    // 不是文件权限位。这里只打开不截断，不改内容。
    OpenOptions::new()
        .write(true)
        .open(&file)
        .expect("测试进程应能以写方式打开该文件");

    // 第 1、2 代（Ubuntu 22.04、Debian 12 的内核）管不住 truncate(2)：单独用 inner 时它会成功，
    // 那里的只读靠外层 bwrap 的只读绑定保证（run_e2e.rs 的
    // ro_is_read_only_and_rw_is_visible_on_host 会试截断），所以这里只在第 3 代起试截断。
    // 以写方式打开从第 1 代起就拦得住，始终要试。
    let try_truncate = landlock_abi() >= LANDLOCK_ABI_WITH_TRUNCATE;
    let code = "\
import os, sys
path, length, try_truncate = sys.argv[1], int(sys.argv[2]), sys.argv[3] == 'true'
attempts = [('open w', lambda: open(path, 'w').close())]
if try_truncate:
    attempts.append(('os.truncate', lambda: os.truncate(path, length)))
for label, attempt in attempts:
    try:
        attempt()
        sys.exit(label + ' should fail')
    except PermissionError:
        pass
";
    let path = file.to_str().expect("测试路径应是 UTF-8");
    let length = TRUNCATE_TO.to_string();
    let flag = try_truncate.to_string();
    let argv = ["-c", code, path, length.as_str(), flag.as_str()];
    let out = run_sandboxed(["--ro", path], PYTHON, &argv);
    assert_success(&out, "--ro 文件不能截断、不能以写方式打开");
    assert_eq!(fs::read_to_string(&file).expect("读文件"), RO_CONTENT);
}

#[test]
fn address_space_limit_causes_memory_error() {
    require(PYTHON);
    // 先确认上限确实落在目标程序上（软硬相同），再确认超限分配得到 MemoryError。
    // 不配「不加上限能分配成功」的对照组：那要真的占用 2 GiB 内存；有了 getrlimit
    // 这一步，MemoryError 来自这个上限的结论已经站得住。
    let code = "\
import resource, sys
limit, size = int(sys.argv[1]), int(sys.argv[2])
if resource.getrlimit(resource.RLIMIT_AS) != (limit, limit):
    sys.exit('RLIMIT_AS not applied: %r' % (resource.getrlimit(resource.RLIMIT_AS),))
try:
    bytearray(size)
    sys.exit('allocation should fail')
except MemoryError:
    pass
";
    let limit = AS_LIMIT.to_string();
    let size = OVERSIZED_ALLOC.to_string();
    let out = run_sandboxed(
        ["--rlimit-as", limit.as_str()],
        PYTHON,
        &["-c", code, limit.as_str(), size.as_str()],
    );
    assert_success(&out, "超过 RLIMIT_AS 的分配应得到 MemoryError");
}

#[test]
fn nproc_limit_makes_fork_fail() {
    require(PYTHON);
    // SAFETY: geteuid 没有参数，总是成功，不涉及内存。
    let euid = unsafe { libc::geteuid() };
    assert_ne!(
        euid, ROOT_UID,
        "本用例不能以 root 运行：root（以及带 CAP_SYS_RESOURCE / CAP_SYS_ADMIN 的进程）\
         不受 RLIMIT_NPROC 约束，fork 会成功，测不出上限。请换普通用户运行。"
    );
    let code = "\
import os, sys
try:
    pid = os.fork()
except BlockingIOError:
    sys.exit()
if not pid:
    os._exit(os.EX_OK)
os.wait()
sys.exit('fork should fail under RLIMIT_NPROC')
";
    let out = run_sandboxed(["--rlimit-nproc", NPROC_LIMIT], PYTHON, &["-c", code]);
    assert_success(&out, "进程数上限下 fork 应得到 BlockingIOError");
}
