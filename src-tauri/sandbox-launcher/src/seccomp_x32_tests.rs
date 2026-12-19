use super::*;

/// 只覆盖本程序用到的几种指令的小解释器，用来按语义检查跳转偏移有没有写错。
fn run(prog: &[sock_filter], arch: u32, nr: u32) -> u32 {
    let mut pc = 0usize;
    let mut acc = 0u32;
    loop {
        let ins = &prog[pc];
        match ins.code {
            c if c == BPF_LD | BPF_W | BPF_ABS => {
                acc = match ins.k {
                    SECCOMP_DATA_NR_OFFSET => nr,
                    SECCOMP_DATA_ARCH_OFFSET => arch,
                    other => panic!("意外的加载偏移 {other}"),
                };
                pc += 1;
            }
            c if c == BPF_JMP | BPF_JEQ | BPF_K => {
                let off = if acc == ins.k { ins.jt } else { ins.jf };
                pc += 1 + usize::from(off);
            }
            c if c == BPF_JMP | BPF_JGE | BPF_K => {
                let off = if acc >= ins.k { ins.jt } else { ins.jf };
                pc += 1 + usize::from(off);
            }
            c if c == BPF_RET | BPF_K => return ins.k,
            other => panic!("意外的指令 {other:#x}"),
        }
    }
}

#[test]
fn program_has_seven_instructions() {
    assert_eq!(program().len(), 7);
}

#[test]
fn key_constants_match_kernel_headers() {
    assert_eq!(AUDIT_ARCH_X86_64, 0xC000_003E);
    assert_eq!(X32_SYSCALL_BIT, 0x4000_0000);
    assert_eq!(ret_errno_enosys(), 0x0005_0000 | 38);
    let prog = program();
    assert_eq!(prog[1].k, AUDIT_ARCH_X86_64);
    assert_eq!(prog[2].k, libc::SECCOMP_RET_KILL_PROCESS);
    assert_eq!(prog[4].k, X32_SYSCALL_BIT);
    assert_eq!(prog[5].k, ret_errno_enosys());
    assert_eq!(prog[6].k, libc::SECCOMP_RET_ALLOW);
}

#[test]
fn wrong_arch_is_killed() {
    // AUDIT_ARCH_I386 = EM_386 | __AUDIT_ARCH_LE
    let i386 = 3 | 0x4000_0000;
    assert_eq!(run(&program(), i386, 1), libc::SECCOMP_RET_KILL_PROCESS);
}

#[test]
fn x32_syscalls_get_enosys() {
    let prog = program();
    for nr in [
        X32_SYSCALL_BIT,
        X32_SYSCALL_BIT | 101,
        X32_SYSCALL_BIT | 272,
        u32::MAX,
    ] {
        assert_eq!(
            run(&prog, AUDIT_ARCH_X86_64, nr),
            ret_errno_enosys(),
            "nr={nr:#x}"
        );
    }
}

#[test]
fn native_syscalls_pass_through() {
    let prog = program();
    for nr in [0u32, 1, 59, 101, 435, X32_SYSCALL_BIT - 1] {
        assert_eq!(
            run(&prog, AUDIT_ARCH_X86_64, nr),
            libc::SECCOMP_RET_ALLOW,
            "nr={nr}"
        );
    }
}
