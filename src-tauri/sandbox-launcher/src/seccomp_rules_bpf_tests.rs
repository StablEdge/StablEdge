//! 把拒绝名单编译成真正的 BPF 程序，再用 bpf_test_vm 按语义检查：给定调用号和参数，
//! 程序返回放行还是 EPERM。和 seccomp_rules_tests.rs 的结构断言互补。

use seccompiler::{BpfProgram, SeccompAction};

use super::*;
use crate::bpf_test_vm::{run, Call};
use crate::seccomp_install::compile;
use crate::seccomp_x32::AUDIT_ARCH_X86_64;

/// 64 位参数高 32 位里随便填的值。内核按 32 位解释的参数会忽略高位，过滤器也必须忽略。
const HIGH_GARBAGE: [u64; 3] = [0, 0x1_0000_0000, 0xffff_ffff_0000_0000];
/// 不在拒绝名单里的 ioctl（asm-generic/ioctls.h）：读终端属性、读窗口大小。
const TCGETS: u64 = 0x5401;
const TIOCGWINSZ: u64 = 0x5413;
/// linux/personality.h：32 位兼容模式，一个「非 0 也非查询」的普通取值。
const PER_LINUX32: u64 = 0x0008;
/// linux/audit.h：AUDIT_ARCH_I386 = EM_386 | __AUDIT_ARCH_LE。
const AUDIT_ARCH_I386: u32 = 3 | 0x4000_0000;

fn eperm_program() -> BpfProgram {
    let rules = eperm_rules(NetPolicy::Deny).expect("规则表应能构造");
    compile(rules, SeccompAction::Errno(libc::EPERM as u32), "测试").expect("应能编译")
}

fn ret_eperm() -> u32 {
    libc::SECCOMP_RET_ERRNO | (libc::EPERM as u32 & libc::SECCOMP_RET_DATA)
}

fn verdict(prog: &BpfProgram, nr: i64, args: &[u64]) -> u32 {
    run(prog, &Call::new(AUDIT_ARCH_X86_64, nr, args))
}

fn assert_denied(prog: &BpfProgram, nr: i64, args: &[u64], what: &str) {
    assert_eq!(verdict(prog, nr, args), ret_eperm(), "{what} 应被拒绝");
}

fn assert_allowed(prog: &BpfProgram, nr: i64, args: &[u64], what: &str) {
    assert_eq!(
        verdict(prog, nr, args),
        libc::SECCOMP_RET_ALLOW,
        "{what} 应放行"
    );
}

#[test]
fn unconditional_entries_are_denied_whatever_the_arguments() {
    let prog = eperm_program();
    for (name, nr) in UNCONDITIONAL_EPERM {
        assert_denied(&prog, *nr, &[], name);
        assert_denied(&prog, *nr, &[u64::MAX, u64::MAX], name);
    }
}

#[test]
fn page_moving_calls_pass_for_self_and_are_denied_for_other_processes() {
    let prog = eperm_program();
    for (name, nr) in CROSS_PROCESS_PAGE_CALLS {
        for high in HIGH_GARBAGE {
            // 进程号在内核里是 int：低 32 位为 0 就是调用者自己，高位填什么都一样。
            assert_allowed(&prog, *nr, &[high], name);
            assert_denied(&prog, *nr, &[1 | high], name);
        }
        assert_denied(&prog, *nr, &[u64::from(u32::MAX)], name);
    }
}

#[test]
fn ordinary_syscalls_pass() {
    let prog = eperm_program();
    for (name, nr) in [
        ("getpid", libc::SYS_getpid),
        ("read", libc::SYS_read),
        ("execve", libc::SYS_execve),
        ("mbind", libc::SYS_mbind),
        ("set_mempolicy", libc::SYS_set_mempolicy),
        ("get_mempolicy", libc::SYS_get_mempolicy),
    ] {
        assert_allowed(&prog, nr, &[], name);
    }
}

#[test]
fn wrong_arch_is_killed() {
    // seccompiler 生成的程序自己也校验 arch（x32 守卫之外的又一道）。
    let prog = eperm_program();
    let call = Call::new(AUDIT_ARCH_I386, libc::SYS_getpid, &[]);
    assert_eq!(run(&prog, &call), libc::SECCOMP_RET_KILL_PROCESS);
}

#[test]
fn ioctl_high_bits_do_not_bypass_denied_commands() {
    // 替代原先「规则不等于 64 位规则」的结构断言：直接看 0x1_0000_5412 这类值会不会漏。
    let prog = eperm_program();
    for cmd in [TIOCSTI, TIOCLINUX, TIOCSETD] {
        for high in HIGH_GARBAGE {
            let what = format!("ioctl({:#x})", cmd | high);
            assert_denied(&prog, libc::SYS_ioctl, &[0, cmd | high], &what);
        }
    }
}

#[test]
fn ioctl_other_commands_pass() {
    let prog = eperm_program();
    for cmd in [TCGETS, TIOCGWINSZ] {
        for high in HIGH_GARBAGE {
            let what = format!("ioctl({:#x})", cmd | high);
            assert_allowed(&prog, libc::SYS_ioctl, &[0, cmd | high], &what);
        }
    }
}

#[test]
fn personality_allows_only_default_and_query() {
    let prog = eperm_program();
    // 两个放行值都能过，说明两个条件是「与」：若是「或」，任何值都会被拒。
    assert_allowed(
        &prog,
        libc::SYS_personality,
        &[PERSONALITY_DEFAULT],
        "personality(0)",
    );
    assert_allowed(
        &prog,
        libc::SYS_personality,
        &[PERSONALITY_QUERY],
        "personality(查询)",
    );
    let no_aslr = libc::ADDR_NO_RANDOMIZE as u32 as u64;
    assert_denied(
        &prog,
        libc::SYS_personality,
        &[no_aslr],
        "ADDR_NO_RANDOMIZE",
    );
    assert_denied(&prog, libc::SYS_personality, &[PER_LINUX32], "PER_LINUX32");
    assert_denied(
        &prog,
        libc::SYS_personality,
        &[PERSONALITY_QUERY - 1],
        "查询值减一",
    );
}

#[test]
fn personality_compares_only_low_32_bits() {
    // 内核的参数是 unsigned int：高位带垃圾时，低 32 位是 0 / 全 1 就等同于 0 / 查询，
    // 低 32 位是别的值就照样生效，过滤器的判断必须和内核一致。
    let prog = eperm_program();
    let no_aslr = libc::ADDR_NO_RANDOMIZE as u32 as u64;
    for high in HIGH_GARBAGE {
        assert_allowed(
            &prog,
            libc::SYS_personality,
            &[high | PERSONALITY_DEFAULT],
            "高位 + 0",
        );
        assert_allowed(
            &prog,
            libc::SYS_personality,
            &[high | PERSONALITY_QUERY],
            "高位 + 查询",
        );
        assert_denied(
            &prog,
            libc::SYS_personality,
            &[high | no_aslr],
            "高位 + ADDR_NO_RANDOMIZE",
        );
    }
}

#[test]
fn socket_and_socketpair_allow_only_af_unix() {
    let prog = eperm_program();
    let unix = libc::AF_UNIX as u32 as u64;
    for (name, nr) in [
        ("socket", libc::SYS_socket),
        ("socketpair", libc::SYS_socketpair),
    ] {
        for high in HIGH_GARBAGE {
            assert_allowed(&prog, nr, &[high | unix], &format!("{name}(AF_UNIX)"));
        }
        for family in [
            libc::AF_INET,
            libc::AF_INET6,
            libc::AF_NETLINK,
            libc::AF_PACKET,
        ] {
            let family = family as u32 as u64;
            assert_denied(&prog, nr, &[family], &format!("{name}({family})"));
        }
    }
}

#[test]
fn clone_denies_any_namespace_flag() {
    let prog = eperm_program();
    let sigchld = libc::SIGCHLD as u32 as u64;
    for (name, flag) in CLONE_NAMESPACE_FLAGS {
        let flag = *flag as u32 as u64;
        for high in HIGH_GARBAGE {
            assert_denied(&prog, libc::SYS_clone, &[high | flag | sigchld], name);
        }
    }
    // 多个标志一起给也拦（任一位命中即可）。
    let all = CLONE_NAMESPACE_FLAGS
        .iter()
        .fold(0u64, |acc, (_, flag)| acc | (*flag as u32 as u64));
    assert_denied(&prog, libc::SYS_clone, &[all], "全部命名空间标志");
}

#[test]
fn clone_for_processes_and_threads_passes() {
    // fork 等价写法和 pthread_create 用的标志组合都不能被误伤。
    let prog = eperm_program();
    let sigchld = libc::SIGCHLD as u32 as u64;
    let thread = [
        libc::CLONE_VM,
        libc::CLONE_FS,
        libc::CLONE_FILES,
        libc::CLONE_SIGHAND,
        libc::CLONE_THREAD,
        libc::CLONE_SYSVSEM,
        libc::CLONE_SETTLS,
        libc::CLONE_PARENT_SETTID,
        libc::CLONE_CHILD_CLEARTID,
    ]
    .iter()
    .fold(0u64, |acc, flag| acc | (*flag as u32 as u64));
    assert_allowed(&prog, libc::SYS_clone, &[sigchld], "fork 式 clone");
    assert_allowed(&prog, libc::SYS_clone, &[thread], "线程式 clone");
}
