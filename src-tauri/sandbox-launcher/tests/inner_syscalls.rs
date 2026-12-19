//! `inner` 子命令的集成测试（三）：在沙箱里真的发起系统调用，按 errno 检查 seccomp 规则。
//!
//! 用 Python ctypes 直接调 syscall(2)，绕过 Python 和 libc 的包装，参数原样到达内核。
//! 调用号、标志、errno 都由 Rust 从 libc crate 取值后经 argv 以 `名字=十进制值` 传给
//! Python，Python 代码里不写数字，免得两边各写一份、写错了也看不出来。
//!
//! 能区分「被 seccomp 拦住」和「内核本来就拒绝」的用例，都配了不经启动器的对照组
//! （`*_control`），证明同一段脚本不加 seccomp 时得到的是另一个 errno。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::process::{Command, Output};

use support::*;

/// linux/unistd.h（x86_64）：x32 系统调用号的标志位。
const X32_SYSCALL_BIT: u64 = 0x4000_0000;
/// asm-generic/ioctls.h。集成测试拿不到二进制 crate 里的同名常量，这里再写一份。
const TIOCSTI: u64 = 0x5412;
const TIOCLINUX: u64 = 0x541C;
const TIOCSETD: u64 = 0x5423;
/// 填进 64 位参数高 32 位的值：内核只看 ioctl cmd 的低 32 位，过滤器也必须如此。
const HIGH_BITS: u64 = 0x1_0000_0000;
/// 一个必然无效的用户态指针：内核访问它会得到 EFAULT。
const BAD_POINTER: u64 = 1;
/// linux/bpf.h：BPF_MAP_CREATE 命令；attr 长度给一个比结构体小的值。
const BPF_MAP_CREATE: u64 = 0;
const BPF_ATTR_SIZE: u64 = 8;
/// personality(0xffffffff) 只查询不修改。
const PERSONALITY_QUERY: u64 = 0xffff_ffff;
/// fork 出的子进程用这个退出码，父进程据此确认子进程真的跑过。
const FORK_CHILD_EXIT_CODE: u64 = 42;
/// `want(..., 'OK')` 里表示「期望调用成功」。
const OK: u64 = 0;

/// 公共前导：`V` 是 Rust 传进来的常量表，`want` 记录不符合预期的调用，`finish` 汇总退出。
const PRELUDE: &str = r#"
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long
V = dict((k, int(v)) for k, v in (a.split('=', 1) for a in sys.argv[1:]))
FAILED = []
def sc(nr, *args):
    ctypes.set_errno(0)
    rc = libc.syscall(ctypes.c_long(nr), *[ctypes.c_ulong(a) for a in args])
    return rc, ctypes.get_errno()
def want(label, result, key):
    rc, err = result
    expect = V[key]
    ok = rc >= 0 if expect == V['OK'] else (rc == -1 and err == expect)
    if not ok:
        FAILED.append('%s: rc=%d errno=%d, want %s=%d' % (label, rc, err, key, expect))
def finish():
    if FAILED:
        sys.stderr.write('\n'.join(FAILED) + '\n')
        sys.exit(1)
"#;

fn script(body: &str) -> String {
    format!("{PRELUDE}{body}\nfinish()\n")
}

/// `名字=值` 形式的参数，外加公共的 OK。
fn var_args(vars: &[(&str, u64)]) -> Vec<String> {
    let mut args: Vec<String> = vars.iter().map(|(k, v)| format!("{k}={v}")).collect();
    args.push(format!("OK={OK}"));
    args
}

fn errno(value: i32) -> u64 {
    u64::try_from(value).expect("errno 是正数")
}

fn nr(value: i64) -> u64 {
    u64::try_from(value).expect("调用号是正数")
}

fn flag(value: i32) -> u64 {
    // 标志位按位原样当作无符号数传。
    u64::from(value as u32)
}

fn in_sandbox(body: &str, vars: &[(&str, u64)]) -> Output {
    require(PYTHON);
    let code = script(body);
    let args = var_args(vars);
    let mut argv: Vec<&str> = vec!["-c", code.as_str()];
    argv.extend(args.iter().map(String::as_str));
    run_sandboxed(NO_EXTRA, PYTHON, &argv)
}

fn direct(body: &str, vars: &[(&str, u64)]) -> Output {
    require(PYTHON);
    Command::new(PYTHON)
        .arg("-c")
        .arg(script(body))
        .args(var_args(vars))
        .output()
        .expect("启动 python3")
}

#[test]
fn x32_syscall_gets_enosys() {
    // 内核没开 x32 ABI 时不加 seccomp 也是 ENOSYS，这条只证明「不被杀、得到 ENOSYS」；
    // 跳转逻辑由 seccomp_x32_tests.rs 按语义覆盖。
    let body = "want('x32 getpid', sc(V['X32_BIT'] | V['SYS_getpid']), 'ENOSYS')";
    let out = in_sandbox(
        body,
        &[
            ("X32_BIT", X32_SYSCALL_BIT),
            ("SYS_getpid", nr(libc::SYS_getpid)),
            ("ENOSYS", errno(libc::ENOSYS)),
        ],
    );
    assert_success(&out, "x32 调用应得到 ENOSYS");
}

#[test]
fn threads_and_fork_still_work() {
    // clone3 被拒成 ENOSYS 后，glibc 应自动退回 clone，线程和子进程照常能建。
    let body = "\
import threading
box = []
t = threading.Thread(target=lambda: box.append(threading.get_ident()))
t.start()
t.join()
if not box:
    FAILED.append('thread did not run')
pid = os.fork()
if pid == 0:
    os._exit(V['CHILD_EXIT'])
_, status = os.waitpid(pid, 0)
if not os.WIFEXITED(status) or os.WEXITSTATUS(status) != V['CHILD_EXIT']:
    FAILED.append('fork child status %d' % status)";
    let out = in_sandbox(body, &[("CHILD_EXIT", FORK_CHILD_EXIT_CODE)]);
    assert_success(&out, "线程和 fork 都应正常");
}

/// clone 带命名空间标志：创建成功（返回 0）的子进程立刻退出，不继续跑脚本。
const CLONE_NEWUSER_BODY: &str = "\
r = sc(V['SYS_clone'], V['CLONE_NEWUSER'] | V['SIGCHLD'], 0, 0, 0, 0)
if r[0] == 0:
    os._exit(0)
if r[0] > 0:
    os.waitpid(r[0], 0)
want('clone(NEWUSER)', r, 'EPERM')";

/// 内核对 CLONE_NEWUSER|CLONE_FS、CLONE_NEWNS|CLONE_FS 本来就返回 EINVAL，且不会建出子进程；
/// 加了 seccomp 则是 EPERM。用它来区分两者。
const CLONE_INVALID_BODY: &str = "\
for name in ('CLONE_NEWUSER', 'CLONE_NEWNS'):
    flags = V[name] | V['CLONE_FS'] | V['SIGCHLD']
    want('clone(%s|FS)' % name, sc(V['SYS_clone'], flags, 0, 0, 0, 0), 'WANT')";

fn clone_vars(want: i32) -> Vec<(&'static str, u64)> {
    vec![
        ("SYS_clone", nr(libc::SYS_clone)),
        ("CLONE_NEWUSER", flag(libc::CLONE_NEWUSER)),
        ("CLONE_NEWNS", flag(libc::CLONE_NEWNS)),
        ("CLONE_FS", flag(libc::CLONE_FS)),
        ("SIGCHLD", flag(libc::SIGCHLD)),
        ("EPERM", errno(libc::EPERM)),
        ("WANT", errno(want)),
    ]
}

#[test]
fn clone_with_namespace_flags_gets_eperm() {
    let out = in_sandbox(CLONE_NEWUSER_BODY, &clone_vars(libc::EPERM));
    assert_success(&out, "clone(CLONE_NEWUSER) 应得到 EPERM");
    let out = in_sandbox(CLONE_INVALID_BODY, &clone_vars(libc::EPERM));
    assert_success(
        &out,
        "clone(命名空间标志|CLONE_FS) 应先被 seccomp 拦成 EPERM",
    );
}

#[test]
fn clone_with_namespace_flags_control() {
    let out = direct(CLONE_INVALID_BODY, &clone_vars(libc::EINVAL));
    assert_success(&out, "对照组：不加 seccomp 时内核返回 EINVAL");
}

#[test]
fn ptrace_and_bpf_get_eperm() {
    // ptrace(TRACEME) 不加 seccomp 时会成功。bpf 的 attr 指针无效：内核 6.x 不加 seccomp
    // 时得到 EFAULT；较老内核在非特权时可能先返回 EPERM，那时这一项区分不出来，
    // 所以 bpf 没有放进对照组。
    let body = "\
want('ptrace(TRACEME)', sc(V['SYS_ptrace'], V['PTRACE_TRACEME'], 0, 0, 0), 'EPERM')
want('bpf', sc(V['SYS_bpf'], V['BPF_MAP_CREATE'], V['BAD_POINTER'], V['ATTR_SIZE']), 'EPERM')";
    let out = in_sandbox(
        body,
        &[
            ("SYS_ptrace", nr(libc::SYS_ptrace)),
            ("PTRACE_TRACEME", u64::from(libc::PTRACE_TRACEME)),
            ("SYS_bpf", nr(libc::SYS_bpf)),
            ("BPF_MAP_CREATE", BPF_MAP_CREATE),
            ("BAD_POINTER", BAD_POINTER),
            ("ATTR_SIZE", BPF_ATTR_SIZE),
            ("EPERM", errno(libc::EPERM)),
        ],
    );
    assert_success(&out, "ptrace、bpf 应得到 EPERM");
}

/// mount 的 type 参数给无效指针：内核先拷贝 type 字符串，不加 seccomp 时得到 EFAULT，
/// 根本走不到权限检查；加了 seccomp 则是 EPERM。
const MOUNT_BODY: &str = "want('mount', sc(V['SYS_mount'], 0, 0, V['BAD_POINTER'], 0, 0), 'WANT')";

fn mount_vars(want: i32) -> [(&'static str, u64); 3] {
    [
        ("SYS_mount", nr(libc::SYS_mount)),
        ("BAD_POINTER", BAD_POINTER),
        ("WANT", errno(want)),
    ]
}

#[test]
fn mount_gets_eperm() {
    let out = in_sandbox(MOUNT_BODY, &mount_vars(libc::EPERM));
    assert_success(&out, "mount 应得到 EPERM");
}

#[test]
fn mount_control() {
    let out = direct(MOUNT_BODY, &mount_vars(libc::EFAULT));
    assert_success(&out, "对照组：不加 seccomp 时 mount 得到 EFAULT");
}

/// 对新打开的 /dev/null 发终端 ioctl，命令号高 32 位填数：不加 seccomp 时内核只看低
/// 32 位，/dev/null 不是终端，得到 ENOTTY；加了 seccomp 则是 EPERM。
const IOCTL_BODY: &str = "\
fd = os.open('/dev/null', os.O_RDWR)
for name in ('TIOCSTI', 'TIOCLINUX', 'TIOCSETD'):
    cmd = V[name] | V['HIGH_BITS']
    want('ioctl(%s|high)' % name, sc(V['SYS_ioctl'], fd, cmd, 0), 'WANT')
os.close(fd)";

fn ioctl_vars(want: i32) -> [(&'static str, u64); 6] {
    [
        ("SYS_ioctl", nr(libc::SYS_ioctl)),
        ("TIOCSTI", TIOCSTI),
        ("TIOCLINUX", TIOCLINUX),
        ("TIOCSETD", TIOCSETD),
        ("HIGH_BITS", HIGH_BITS),
        ("WANT", errno(want)),
    ]
}

#[test]
fn ioctl_with_high_bits_gets_eperm() {
    let out = in_sandbox(IOCTL_BODY, &ioctl_vars(libc::EPERM));
    assert_success(&out, "高位带数的终端 ioctl 应得到 EPERM");
}

#[test]
fn ioctl_with_high_bits_control() {
    let out = direct(IOCTL_BODY, &ioctl_vars(libc::ENOTTY));
    assert_success(&out, "对照组：不加 seccomp 时得到 ENOTTY");
}

/// socketpair：AF_UNIX 必须能建；AF_INET 不加 seccomp 时内核返回 EOPNOTSUPP，
/// 加了 seccomp 则是 EPERM。
const SOCKETPAIR_BODY: &str = "\
sv = (ctypes.c_int * 2)()
r = sc(V['SYS_socketpair'], V['AF_UNIX'], V['SOCK_STREAM'], 0, ctypes.addressof(sv))
want('socketpair(AF_UNIX)', r, 'OK')
if r[0] == 0:
    os.close(sv[0])
    os.close(sv[1])
r = sc(V['SYS_socketpair'], V['AF_INET'], V['SOCK_STREAM'], 0, ctypes.addressof(sv))
want('socketpair(AF_INET)', r, 'WANT')";

fn socketpair_vars(want: i32) -> [(&'static str, u64); 5] {
    [
        ("SYS_socketpair", nr(libc::SYS_socketpair)),
        ("AF_UNIX", flag(libc::AF_UNIX)),
        ("AF_INET", flag(libc::AF_INET)),
        ("SOCK_STREAM", flag(libc::SOCK_STREAM)),
        ("WANT", errno(want)),
    ]
}

#[test]
fn socketpair_allows_only_af_unix() {
    let out = in_sandbox(SOCKETPAIR_BODY, &socketpair_vars(libc::EPERM));
    assert_success(&out, "socketpair(AF_UNIX) 成功、AF_INET 得到 EPERM");
}

#[test]
fn socketpair_control() {
    let out = direct(SOCKETPAIR_BODY, &socketpair_vars(libc::EOPNOTSUPP));
    assert_success(&out, "对照组：不加 seccomp 时 AF_INET 得到 EOPNOTSUPP");
}

#[test]
fn personality_query_allowed_but_changes_denied() {
    // 不加 seccomp 时 ADDR_NO_RANDOMIZE 对非特权进程也会成功，所以 EPERM 只能来自过滤器。
    let body = "\
want('personality(query)', sc(V['SYS_personality'], V['QUERY']), 'OK')
want('personality(ADDR_NO_RANDOMIZE)', sc(V['SYS_personality'], V['NO_ASLR']), 'EPERM')";
    let out = in_sandbox(
        body,
        &[
            ("SYS_personality", nr(libc::SYS_personality)),
            ("QUERY", PERSONALITY_QUERY),
            ("NO_ASLR", flag(libc::ADDR_NO_RANDOMIZE)),
            ("EPERM", errno(libc::EPERM)),
        ],
    );
    assert_success(&out, "personality 查询放行、ADDR_NO_RANDOMIZE 被拒");
}
