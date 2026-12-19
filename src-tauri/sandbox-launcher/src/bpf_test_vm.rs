//! 测试专用：一个按内核语义执行 seccomp 经典 BPF 程序的小解释器。
//!
//! 为什么需要它：只比较 `SeccompRule` 结构是否相等，测不出「编译成 BPF 后到底拦不拦」，
//! 比如 32 位比较是否真的只看低 32 位、一条规则里的多个条件是不是「与」。
//! 这里把 seccompiler 编出来的程序在用户态跑一遍，按语义断言。
//!
//! 只支持 seccompiler 0.5.0 实际会生成的指令（已在它的源码 backend/ 下逐一核对）：
//! LD W ABS、ALU AND K、JMP JA / JEQ / JGT / JGE / JSET（K）、RET K。
//! 遇到别的指令直接 panic，免得悄悄算错。

use seccompiler::sock_filter;

// linux/bpf_common.h 的指令编码，和 seccomp_x32.rs 一样按 u16 定义。
const BPF_CLASS_MASK: u16 = 0x07;
const BPF_LD: u16 = 0x00;
const BPF_ALU: u16 = 0x04;
const BPF_JMP: u16 = 0x05;
const BPF_RET: u16 = 0x06;
const BPF_W: u16 = 0x00;
const BPF_ABS: u16 = 0x20;
const BPF_AND: u16 = 0x50;
const BPF_JA: u16 = 0x00;
const BPF_JEQ: u16 = 0x10;
const BPF_JGT: u16 = 0x20;
const BPF_JGE: u16 = 0x30;
const BPF_JSET: u16 = 0x40;
const BPF_K: u16 = 0x00;

/// `struct seccomp_data` 的大小是 64 字节，按 32 位字算 16 个。
const SECCOMP_DATA_WORDS: usize = 16;
/// 每个字 4 字节；LD W ABS 的偏移必须按它对齐。
const WORD_BYTES: u32 = 4;
/// 各字段所在的字下标：nr、arch、instruction_pointer（低、高）、args[i]（低、高）。
const NR_WORD: usize = 0;
const ARCH_WORD: usize = 1;
const ARGS_FIRST_WORD: usize = 4;
/// 系统调用最多 6 个参数。
pub const ARG_COUNT: usize = 6;
const LOW_HALF_MASK: u64 = 0xffff_ffff;
const HALF_BITS: u32 = 32;

/// 一次系统调用在过滤器眼里的样子。
#[derive(Debug, Clone, Copy)]
pub struct Call {
    pub arch: u32,
    pub nr: i64,
    pub args: [u64; ARG_COUNT],
}

impl Call {
    /// 只给前几个参数，其余填 0。
    pub fn new(arch: u32, nr: i64, leading: &[u64]) -> Self {
        assert!(leading.len() <= ARG_COUNT, "参数太多");
        let mut args = [0u64; ARG_COUNT];
        args[..leading.len()].copy_from_slice(leading);
        Call { arch, nr, args }
    }

    /// 按小端 x86_64 的内存布局摆成 16 个 32 位字：参数 i 的低 32 位在
    /// 4 + 2i，高 32 位在 5 + 2i。instruction_pointer 填 0（规则不看它）。
    fn words(&self) -> [u32; SECCOMP_DATA_WORDS] {
        let mut words = [0u32; SECCOMP_DATA_WORDS];
        // 内核里 nr 是 int，这里按位原样放进 32 位字。
        words[NR_WORD] = self.nr as u32;
        words[ARCH_WORD] = self.arch;
        for (i, arg) in self.args.iter().enumerate() {
            words[ARGS_FIRST_WORD + 2 * i] = (arg & LOW_HALF_MASK) as u32;
            words[ARGS_FIRST_WORD + 2 * i + 1] = (arg >> HALF_BITS) as u32;
        }
        words
    }
}

fn load(words: &[u32; SECCOMP_DATA_WORDS], offset: u32) -> u32 {
    assert_eq!(offset % WORD_BYTES, 0, "未对齐的加载偏移 {offset}");
    let index = (offset / WORD_BYTES) as usize;
    assert!(index < SECCOMP_DATA_WORDS, "加载偏移越界 {offset}");
    words[index]
}

/// 跑一遍程序，返回 RET 的值（SECCOMP_RET_* 加数据）。
pub fn run(prog: &[sock_filter], call: &Call) -> u32 {
    let words = call.words();
    let mut acc = 0u32;
    let mut pc = 0usize;
    loop {
        let ins = prog
            .get(pc)
            .unwrap_or_else(|| panic!("跳出了程序末尾 pc={pc}"));
        let code = ins.code;
        match code & BPF_CLASS_MASK {
            BPF_LD => {
                assert_eq!(code, BPF_LD | BPF_W | BPF_ABS, "不支持的加载指令 {code:#x}");
                acc = load(&words, ins.k);
                pc += 1;
            }
            BPF_ALU => {
                assert_eq!(
                    code,
                    BPF_ALU | BPF_AND | BPF_K,
                    "不支持的运算指令 {code:#x}"
                );
                acc &= ins.k;
                pc += 1;
            }
            BPF_JMP if code == BPF_JMP | BPF_JA => {
                pc += 1 + ins.k as usize;
            }
            BPF_JMP => {
                let taken = match code {
                    c if c == BPF_JMP | BPF_JEQ | BPF_K => acc == ins.k,
                    c if c == BPF_JMP | BPF_JGT | BPF_K => acc > ins.k,
                    c if c == BPF_JMP | BPF_JGE | BPF_K => acc >= ins.k,
                    c if c == BPF_JMP | BPF_JSET | BPF_K => acc & ins.k != 0,
                    other => panic!("不支持的跳转指令 {other:#x}"),
                };
                let offset = if taken { ins.jt } else { ins.jf };
                pc += 1 + usize::from(offset);
            }
            BPF_RET => {
                assert_eq!(code, BPF_RET | BPF_K, "不支持的返回指令 {code:#x}");
                return ins.k;
            }
            _ => panic!("不支持的指令 {code:#x}"),
        }
    }
}

#[test]
fn layout_matches_seccompiler_offsets() {
    // seccompiler 0.5.0：参数 i 的偏移 = 16 + 8i（低 32 位），高 32 位再加 4。
    const ARGS_OFFSET: u32 = 16;
    const ARG_SIZE: u32 = 8;
    const LOW: u64 = 0x1111_2222;
    const HIGH: u64 = 0x3333_4444;
    for i in 0..ARG_COUNT {
        let mut leading = [0u64; ARG_COUNT];
        leading[i] = (HIGH << HALF_BITS) | LOW;
        let words = Call::new(0, 0, &leading).words();
        let low_offset = ARGS_OFFSET + ARG_SIZE * i as u32;
        assert_eq!(u64::from(load(&words, low_offset)), LOW);
        assert_eq!(u64::from(load(&words, low_offset + WORD_BYTES)), HIGH);
    }
}
