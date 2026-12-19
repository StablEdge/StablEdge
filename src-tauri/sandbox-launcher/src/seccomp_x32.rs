//! 过滤器 1：手写的架构 / x32 守卫。
//!
//! 为什么手写：seccompiler 只能按单个系统调用号写规则。x86_64 内核同时接受
//! x32 ABI 的调用（调用号带 `__X32_SYSCALL_BIT` = 0x40000000），同一个系统调用
//! 在 x32 下是另一个调用号，按 x86_64 调用号写的拒绝名单会被它整个绕过。
//! seccompiler 生成的程序只校验 `arch` 字段，而 x32 调用的 arch 同样是
//! AUDIT_ARCH_X86_64，校验不出来，所以要单独装一个按调用号范围拦截的过滤器。

use seccompiler::{sock_filter, BpfProgram};

/// `struct seccomp_data` 里 `nr` 和 `arch` 的偏移（linux/seccomp.h）。
pub const SECCOMP_DATA_NR_OFFSET: u32 = 0;
pub const SECCOMP_DATA_ARCH_OFFSET: u32 = 4;

/// linux/audit.h：`EM_X86_64 | __AUDIT_ARCH_64BIT | __AUDIT_ARCH_LE`。
/// libc crate 没有导出这个常量，按头文件定义写死。
pub const AUDIT_ARCH_X86_64: u32 = 62 | 0x8000_0000 | 0x4000_0000;

/// linux/unistd.h（x86_64）：x32 系统调用号的标志位。
pub const X32_SYSCALL_BIT: u32 = 0x4000_0000;

// linux/bpf_common.h 的指令编码。libc 里同名常量是 u32，而 sock_filter.code
// 是 u16，这里直接按 u16 定义，省掉到处转换。
const BPF_LD: u16 = 0x00;
const BPF_W: u16 = 0x00;
const BPF_ABS: u16 = 0x20;
const BPF_JMP: u16 = 0x05;
const BPF_JEQ: u16 = 0x10;
const BPF_JGE: u16 = 0x30;
const BPF_K: u16 = 0x00;
const BPF_RET: u16 = 0x06;

fn stmt(code: u16, k: u32) -> sock_filter {
    sock_filter {
        code,
        jt: 0,
        jf: 0,
        k,
    }
}

fn jump(code: u16, k: u32, jt: u8, jf: u8) -> sock_filter {
    sock_filter { code, jt, jf, k }
}

/// 返回 ERRNO(ENOSYS) 的动作值。用 ENOSYS 而不是 EPERM：x32 调用在正常系统上
/// 本来就可能没开（CONFIG_X86_X32_ABI），ENOSYS 与「内核不支持」的表现一致。
pub fn ret_errno_enosys() -> u32 {
    libc::SECCOMP_RET_ERRNO | (libc::ENOSYS as u32 & libc::SECCOMP_RET_DATA)
}

/// 构造过滤器 1 的 BPF 程序（纯函数）。
///
/// ```text
/// 0: A = arch
/// 1: if A == AUDIT_ARCH_X86_64 跳到 3，否则到 2
/// 2: return KILL_PROCESS            // 其他架构（如 i386 的 int 0x80）一律杀掉
/// 3: A = nr
/// 4: if A >= 0x40000000 到 5，否则跳到 6
/// 5: return ERRNO(ENOSYS)           // x32 调用
/// 6: return ALLOW                   // 其余交给后面的过滤器
/// ```
pub fn program() -> BpfProgram {
    vec![
        stmt(BPF_LD | BPF_W | BPF_ABS, SECCOMP_DATA_ARCH_OFFSET),
        jump(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
        stmt(BPF_RET | BPF_K, libc::SECCOMP_RET_KILL_PROCESS),
        stmt(BPF_LD | BPF_W | BPF_ABS, SECCOMP_DATA_NR_OFFSET),
        jump(BPF_JMP | BPF_JGE | BPF_K, X32_SYSCALL_BIT, 0, 1),
        stmt(BPF_RET | BPF_K, ret_errno_enosys()),
        stmt(BPF_RET | BPF_K, libc::SECCOMP_RET_ALLOW),
    ]
}

#[cfg(test)]
#[path = "seccomp_x32_tests.rs"]
mod tests;
