//! 资源上限。只设调用方给了的项；没给的保持继承值，不擅自放宽或收紧。
//!
//! RLIMIT_NPROC 的计数范围：内核拿「同一用户的进程（线程）总数」和它比，
//! 不是「这个进程的后代数」。
//! - 经 `run` 启动时（在 bwrap 建的 user namespace 里），实测（Ubuntu 24.04，内核 6.8）：
//!   沙箱里设成 20，该用户在沙箱外有 111 个进程，沙箱里仍能 fork 18 个才被拒。
//!   即 6.8 上它按 user namespace 计数，不连累沙箱外。Ubuntu 22.04（5.15）、Debian 12
//!   （6.1）上是否同样如此还没有实测。
//! - 单独用 `inner`（不在新的 user namespace 里）时，按整个用户计数：用户在别处
//!   已有的进程也算在内，上限小于现有进程数时目标程序一个子进程也建不了。
//!
//! 内存和 CPU 的准确上限仍要靠 cgroup，rlimit 只是单进程级别的兜底。

use std::io;

use crate::args::InnerArgs;
use crate::error::SbxError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Resource {
    AddressSpace,
    Data,
    Cpu,
    Processes,
}

impl Resource {
    fn label(self) -> &'static str {
        match self {
            Resource::AddressSpace => "RLIMIT_AS",
            Resource::Data => "RLIMIT_DATA",
            Resource::Cpu => "RLIMIT_CPU",
            Resource::Processes => "RLIMIT_NPROC",
        }
    }
}

/// 计算 (软上限, 硬上限)。
///
/// CPU 的硬上限比软上限多 1 秒：到软上限时内核先发 SIGXCPU，进程若忽略或
/// 捕获了它，再过 1 秒到硬上限时内核发 SIGKILL 兜底。其余资源（含进程数）
/// 软硬相同，免得目标程序自己把软上限调高。
fn limits_for(resource: Resource, value: u64) -> Result<(u64, u64), SbxError> {
    match resource {
        Resource::Cpu => value
            .checked_add(1)
            .map(|hard| (value, hard))
            .ok_or_else(|| SbxError::RlimitFailed("RLIMIT_CPU 的值超出范围".to_string())),
        Resource::AddressSpace | Resource::Data | Resource::Processes => Ok((value, value)),
    }
}

fn set(resource: Resource, value: u64) -> Result<(), SbxError> {
    let (soft, hard) = limits_for(resource, value)?;
    let limit = libc::rlimit {
        rlim_cur: soft as libc::rlim_t,
        rlim_max: hard as libc::rlim_t,
    };
    // glibc 和 musl 里 RLIMIT_* 的类型不同（c_uint / c_int），各分支直接用常量，
    // 让类型跟着目标平台的 setrlimit 签名走。
    // SAFETY（下面四个分支相同）：limit 是栈上有效的 rlimit，setrlimit 只读它。
    let rc = match resource {
        // SAFETY: 见上。
        Resource::AddressSpace => unsafe { libc::setrlimit(libc::RLIMIT_AS, &limit) },
        // SAFETY: 见上。
        Resource::Data => unsafe { libc::setrlimit(libc::RLIMIT_DATA, &limit) },
        // SAFETY: 见上。
        Resource::Cpu => unsafe { libc::setrlimit(libc::RLIMIT_CPU, &limit) },
        // SAFETY: 见上。
        Resource::Processes => unsafe { libc::setrlimit(libc::RLIMIT_NPROC, &limit) },
    };
    if rc != 0 {
        let err = io::Error::last_os_error();
        return Err(SbxError::RlimitFailed(format!(
            "设置 {} 为 {soft}/{hard} 失败：{err}",
            resource.label()
        )));
    }
    Ok(())
}

/// 按参数设置资源上限。
pub fn apply(args: &InnerArgs) -> Result<(), SbxError> {
    let wanted = [
        (Resource::AddressSpace, args.rlimit_as),
        (Resource::Data, args.rlimit_data),
        (Resource::Cpu, args.rlimit_cpu),
        (Resource::Processes, args.rlimit_nproc),
    ];
    for (resource, value) in wanted {
        if let Some(value) = value {
            set(resource, value)?;
        }
    }
    Ok(())
}
