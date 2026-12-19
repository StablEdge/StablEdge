//! Linux：长驻 Worker 的内存上限怎么从清单里的 `memory_mb` 算出来。
//!
//! Linux 上这个上限落在启动器的 `--rlimit-data` 上（为什么不用 `--rlimit-as` 见
//! `security/sandbox/linux_args.rs`）。它限的是数据段的地址空间：每个线程的栈、运行时给自己留的堆都
//! 算在里面，不管真用了多少。解释器还没执行插件的一行代码就已经占掉一截，清单值原样当上限的话，
//! 留给插件自己的就不是作者写的那个数，写得小的直接起不来或者一做异步读写就死。
//!
//! 所以宿主在这里按运行时种类加一截固定的余量，清单值的意思保持「留给插件自己的量」。加多少是插件
//! 这一层的事，沙箱那一层（`security/sandbox/linux_worker.rs`）只管照数去限。数字是量出来的，证据和
//! 量法见 `security/sandbox/NOTES.md` 的「长驻 Worker 的已知限制」。
//!
//! - 只在 Linux 上、只在长驻 Worker 这一处加。别的平台的上限不是这个算法，清单值在那里原样生效。
//! - 入口本身是可执行文件时不加：它起多少线程、留多少堆是作者自己的程序决定的，这里没有一个对谁都
//!   合适的数，由作者自己量。
//! - 运行时种类按入口的扩展名分，和 `process.rs` 的 `executable_and_args` 选解释器用的是同一条规则。
//!   那边多认一种脚本而这里没跟上的话，新的那种会悄悄拿到 0，所以用例钉住两处一致。

use std::path::Path;

const BYTES_PER_MB: u64 = 1024 * 1024;

// 下面两个数的取法是同一条：验收样本 Worker 跑完全部检查时的 VmData 峰值（解释器、它自己起的线程都算），
// 向上取到 32 MB 的整数倍；再验一道「跑完全部检查后还占得住清单值」。11-23 在一台 Ubuntu 24.04
// 虚拟机里用真启动器量的，只这一台机器。

/// Node 自己占的。量的是自带的 Node v22.23.0：空转约 49 MB，一做异步文件读写线程池起满约 84 MB
/// （10 个线程），样本跑完全部检查约 88～91 MB。余量 64 不够（跑完检查再占住清单值就死）、96 够，
/// 够但不宽：占满清单值后只剩约 7 MB。换 Node 大版本要重量。
pub(super) const NODE_RUNTIME_OVERHEAD_MB: u32 = 96;
/// Python 自己占的。量的是虚拟机里系统的 Python 3.12.3，不是包里带的那份（真包出来后要在包里那份上
/// 重量）：光解释器约 5 MB，样本起来后约 7 MB，样本跑完全部检查的峰值约 32.7 MB——峰值在两进程的进程池
/// 活着的时候，池子自己起 3 个管理线程，每个线程的栈 8 MB 算在里面。余量 32 不够（跑完检查再占住清单值，
/// 差一两兆占不满）、64 够，占满后离上限约剩 31 MB。作者自己起的线程每个另占约 8 MB，不在这个数里。
/// 换 Python 版本要重量。
pub(super) const PYTHON_RUNTIME_OVERHEAD_MB: u32 = 64;

/// 交给启动器的内存上限（字节）：清单值加上入口所用运行时自己占的那一截。
pub(super) fn memory_limit_bytes(entrypoint: &Path, memory_mb: u32) -> u64 {
    let overhead_mb = match entrypoint.extension().and_then(|value| value.to_str()) {
        Some("js" | "mjs") => NODE_RUNTIME_OVERHEAD_MB,
        Some("py") => PYTHON_RUNTIME_OVERHEAD_MB,
        _ => 0,
    };
    (u64::from(memory_mb) + u64::from(overhead_mb)).saturating_mul(BYTES_PER_MB)
}

#[cfg(test)]
#[path = "linux_memory_tests.rs"]
mod tests;
