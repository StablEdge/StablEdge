//! `inner` 子命令的集成测试（一）：文件系统、执行、网络、命名空间、ioctl。
//! 更细的系统调用用例在 inner_syscalls.rs，进程状态在 inner_state.rs。
//!
//! 启动真二进制，需要内核支持 Landlock（5.13+）。内核不支持时启动器会以
//! SBX_LANDLOCK_UNAVAILABLE 失败，这些测试也会跟着失败，这是有意的。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::fs;

use support::*;

#[test]
fn reads_inside_ro_and_denies_outside() {
    require(CAT);
    let tmp = TempDir::new("read");
    let ro = tmp.subdir("ro");
    let other = tmp.subdir("other");
    fs::write(ro.join("secret.txt"), "sbx-visible").expect("写文件");
    fs::write(other.join("hidden.txt"), "sbx-hidden").expect("写文件");

    let rules = ["--ro", ro.to_str().expect("utf8")];
    let out = run_sandboxed(rules, CAT, &[ro.join("secret.txt").to_str().expect("utf8")]);
    assert_success(&out, "读 --ro 目录里的文件");
    assert_eq!(stdout_text(&out), "sbx-visible");

    let out = run_sandboxed(
        rules,
        CAT,
        &[other.join("hidden.txt").to_str().expect("utf8")],
    );
    assert!(!out.status.success(), "规则之外的文件应读不到");
    assert!(!stdout_text(&out).contains("sbx-hidden"));
}

#[test]
fn writes_inside_rw_but_not_inside_ro() {
    require(PYTHON);
    let tmp = TempDir::new("write");
    let rw = tmp.subdir("rw");
    let ro = tmp.subdir("ro");
    let code = "import sys\nwith open(sys.argv[1], 'w') as f:\n    f.write('x')\n";
    let rules = [
        "--rw",
        rw.to_str().expect("utf8"),
        "--ro",
        ro.to_str().expect("utf8"),
    ];

    let target = rw.join("new.txt");
    let out = run_sandboxed(rules, PYTHON, &["-c", code, target.to_str().expect("utf8")]);
    assert_success(&out, "写 --rw 目录");
    assert_eq!(fs::read_to_string(&target).expect("文件应已写出"), "x");

    let target = ro.join("new.txt");
    let out = run_sandboxed(rules, PYTHON, &["-c", code, target.to_str().expect("utf8")]);
    assert!(!out.status.success(), "--ro 目录不应可写");
    assert!(!target.exists(), "--ro 目录里不应出现新文件");
}

#[test]
fn exec_denied_in_rw_but_allowed_in_rx() {
    require(CAT);
    let tmp = TempDir::new("exec");
    let rw = tmp.subdir("rw");
    let rx = tmp.subdir("rx");
    // fs::copy 会连权限位一起复制，复制出来的 cat 仍是可执行文件。
    fs::copy(CAT, rw.join("cat")).expect("复制 cat");
    fs::copy(CAT, rx.join("cat")).expect("复制 cat");
    let rules = [
        "--rw",
        rw.to_str().expect("utf8"),
        "--rx",
        rx.to_str().expect("utf8"),
    ];

    let out = run_sandboxed(rules, rw.join("cat"), &["/dev/null"]);
    assert_failure(&out, 126, "SBX_EXEC_DENIED");

    let out = run_sandboxed(rules, rx.join("cat"), &["/dev/null"]);
    assert_success(&out, "执行 --rx 目录里的 cat");
}

#[test]
fn inet_socket_denied_unix_socket_allowed() {
    require(PYTHON);
    let code = "\
import socket, sys
try:
    socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sys.exit(3)
except PermissionError:
    pass
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.close()
";
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", code]);
    assert_success(&out, "AF_INET 被拒、AF_UNIX 可建");
}

#[test]
fn user_namespace_creation_fails() {
    // 直接调 unshare(CLONE_NEWUSER) 并检查 errno 是 EPERM：只看 `unshare -U` 失败
    // 分不清是被 seccomp 拦住，还是别的原因（程序不存在、写 uid_map 失败等）。
    require(PYTHON);
    let code = "\
import ctypes, sys
libc = ctypes.CDLL(None, use_errno=True)
flag, eperm = int(sys.argv[1]), int(sys.argv[2])
rc = libc.unshare(ctypes.c_int(flag))
err = ctypes.get_errno()
if rc != -1 or err != eperm:
    sys.stderr.write('unshare rc=%d errno=%d\\n' % (rc, err))
    sys.exit(1)
";
    let flag = libc::CLONE_NEWUSER.to_string();
    let eperm = libc::EPERM.to_string();
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", code, &flag, &eperm]);
    assert_success(&out, "unshare(CLONE_NEWUSER) 应得到 EPERM");
}

/// asm-generic/ioctls.h。启动器是二进制 crate，集成测试拿不到它里面的同名常量。
const TIOCSTI: u64 = 0x5412;

#[test]
fn tiocsti_ioctl_gets_eperm() {
    require(PYTHON);
    let code = "\
import ctypes, sys
libc = ctypes.CDLL(None, use_errno=True)
cmd, eperm = int(sys.argv[1]), int(sys.argv[2])
ch = ctypes.c_char(b'x')
rc = libc.ioctl(0, ctypes.c_ulong(cmd), ctypes.byref(ch))
err = ctypes.get_errno()
print(rc, err)
sys.exit(0 if rc == -1 and err == eperm else 4)
";
    let cmd = TIOCSTI.to_string();
    let eperm = libc::EPERM.to_string();
    let out = run_sandboxed(NO_EXTRA, PYTHON, &["-c", code, &cmd, &eperm]);
    assert_success(&out, "ioctl(TIOCSTI) 应得到 EPERM");
}
