//! macOS 系统指标采样（保护清单 §87）：给插件 `host.system_metrics.sample` 提供
//! CPU 占用、内存占用和开机时长，输出与 Windows 版 [`super::system_metrics`] 同一结构。
//!
//! - CPU：`host_statistics(HOST_CPU_LOAD_INFO)` 取全机累计 tick，与上一次采样做差；
//!   第一次没有基线返回 0（与 Windows 版同语义）。
//! - 内存：`host_statistics64(HOST_VM_INFO64)`，「已用」按活动监视器的口径
//!   = App 内存（internal − purgeable）+ 联动（wired）+ 压缩；总量取 `hw.memsize`。
//! - 运行时长：`kern.boottime` 到现在的秒数（含睡眠，与 Windows `GetTickCount64` 一致）。

use super::system_metrics::SystemMetricsSample;
use std::sync::{Mutex, OnceLock};

/// CPU 状态下标（mach/machine.h）：USER=0 SYSTEM=1 IDLE=2 NICE=3。
const CPU_STATE_COUNT: usize = libc::CPU_STATE_MAX as usize;

extern "C" {
    /// mach/mach_host.h；libc 未导出。返回 host 统计用的页大小（字节）。
    fn host_page_size(
        host: libc::host_t,
        out_page_size: *mut libc::vm_size_t,
    ) -> libc::kern_return_t;
}

/// 两次累计 tick 之间的 CPU 占用百分比。tick 是 u32，长时间开机会回绕，按回绕差计算。
fn cpu_percent_between(
    before: [u32; CPU_STATE_COUNT],
    after: [u32; CPU_STATE_COUNT],
) -> Option<f64> {
    let mut total: u64 = 0;
    let mut idle: u64 = 0;
    for (index, (old, new)) in before.iter().zip(after.iter()).enumerate() {
        let delta = u64::from(new.wrapping_sub(*old));
        total = total.saturating_add(delta);
        if index == libc::CPU_STATE_IDLE as usize {
            idle = delta;
        }
    }
    (total > 0)
        .then(|| (100.0 * total.saturating_sub(idle) as f64 / total as f64).clamp(0.0, 100.0))
}

/// 已用内存占总量的百分比；总量为 0 时返回 0。
fn memory_percent_of(used_bytes: u64, total_bytes: u64) -> f64 {
    if total_bytes == 0 {
        return 0.0;
    }
    (100.0 * used_bytes.min(total_bytes) as f64 / total_bytes as f64).clamp(0.0, 100.0)
}

#[allow(deprecated)]
fn host_port() -> libc::host_t {
    static HOST: OnceLock<libc::host_t> = OnceLock::new();
    // SAFETY: mach_host_self 无参数，返回本机 host 端口的 send right；只取一次并缓存，
    // 避免每次采样都给端口加一次引用计数。
    *HOST.get_or_init(|| unsafe { libc::mach_host_self() })
}

fn cpu_ticks(host: libc::host_t) -> Result<[u32; CPU_STATE_COUNT], String> {
    // SAFETY: host_cpu_load_info 只含 u32 数组，全零是合法值。
    let mut info: libc::host_cpu_load_info = unsafe { std::mem::zeroed() };
    let mut count: libc::mach_msg_type_number_t = libc::HOST_CPU_LOAD_INFO_COUNT;
    // SAFETY: 输出指针指向我们持有、大小为 HOST_CPU_LOAD_INFO_COUNT 个 integer_t 的结构体，
    // count 与之匹配，内核不会写越界。
    let rc = unsafe {
        libc::host_statistics(
            host,
            libc::HOST_CPU_LOAD_INFO,
            (&mut info as *mut libc::host_cpu_load_info).cast(),
            &mut count,
        )
    };
    if rc != libc::KERN_SUCCESS {
        return Err(format!("host_statistics(HOST_CPU_LOAD_INFO) failed: {rc}"));
    }
    Ok(info.cpu_ticks)
}

fn sysctl_value<T: Copy>(name: &std::ffi::CStr) -> Result<T, String> {
    // SAFETY: 只用于 u64 / timeval 这类纯数据类型，全零合法。
    let mut value: T = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<T>();
    // SAFETY: 名字是 NUL 结尾的 C 字符串；输出缓冲与长度由我们持有，内核按 len 写入不越界。
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            (&mut value as *mut T).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || len != std::mem::size_of::<T>() {
        return Err(format!("sysctl {name:?} failed"));
    }
    Ok(value)
}

fn used_memory_bytes(host: libc::host_t) -> Result<u64, String> {
    // SAFETY: vm_statistics64 只含整数字段，全零合法。
    let mut stats: libc::vm_statistics64 = unsafe { std::mem::zeroed() };
    let mut count: libc::mach_msg_type_number_t = libc::HOST_VM_INFO64_COUNT;
    // SAFETY: 输出指针指向我们持有的 vm_statistics64，count 为其 integer_t 个数。
    let rc = unsafe {
        libc::host_statistics64(
            host,
            libc::HOST_VM_INFO64,
            (&mut stats as *mut libc::vm_statistics64).cast(),
            &mut count,
        )
    };
    if rc != libc::KERN_SUCCESS {
        return Err(format!("host_statistics64(HOST_VM_INFO64) failed: {rc}"));
    }
    let mut page_size: libc::vm_size_t = 0;
    // SAFETY: 输出指针指向本地变量。
    let rc = unsafe { host_page_size(host, &mut page_size) };
    if rc != libc::KERN_SUCCESS || page_size == 0 {
        return Err(format!("host_page_size failed: {rc}"));
    }
    // vm_statistics64 是 packed 结构体，按值拷出字段，不取引用。
    let internal = u64::from(stats.internal_page_count);
    let purgeable = u64::from(stats.purgeable_count);
    let wired = u64::from(stats.wire_count);
    let compressed = u64::from(stats.compressor_page_count);
    let pages = internal
        .saturating_sub(purgeable)
        .saturating_add(wired)
        .saturating_add(compressed);
    Ok(pages.saturating_mul(page_size as u64))
}

fn uptime_seconds() -> Result<u64, String> {
    let boot: libc::timeval = sysctl_value(c"kern.boottime")?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_secs();
    Ok(now.saturating_sub(u64::try_from(boot.tv_sec).unwrap_or(0)))
}

pub(crate) fn sample_macos() -> Result<SystemMetricsSample, String> {
    static PREVIOUS_CPU: OnceLock<Mutex<Option<[u32; CPU_STATE_COUNT]>>> = OnceLock::new();

    let host = host_port();
    let current = cpu_ticks(host)?;
    let total_memory: u64 = sysctl_value(c"hw.memsize")?;
    let memory_percent = memory_percent_of(used_memory_bytes(host)?, total_memory);
    let uptime_seconds = uptime_seconds()?;

    let mut previous = PREVIOUS_CPU
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| "CPU sample state is unavailable".to_string())?;
    let cpu_percent = previous
        .replace(current)
        .and_then(|before| cpu_percent_between(before, current))
        .unwrap_or(0.0);

    Ok(SystemMetricsSample {
        sampled_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        cpu_percent,
        memory_percent,
        uptime_seconds,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_percent_uses_idle_delta_and_handles_wraparound() {
        assert_eq!(cpu_percent_between([0; 4], [0; 4]), None);
        let percent = cpu_percent_between([10, 10, 10, 10], [40, 10, 70, 10]).unwrap();
        assert!((percent - 33.333).abs() < 0.01);
        // user tick 从 u32::MAX 回绕到 9：差值按 10 计。
        let percent = cpu_percent_between([u32::MAX, 0, 0, 0], [9, 0, 10, 0]).unwrap();
        assert!((percent - 50.0).abs() < 0.01);
    }

    #[test]
    fn memory_percent_is_bounded() {
        assert_eq!(memory_percent_of(1, 0), 0.0);
        assert_eq!(memory_percent_of(50, 100), 50.0);
        assert_eq!(memory_percent_of(200, 100), 100.0);
    }

    #[test]
    fn live_sample_is_bounded() {
        let _first = sample_macos().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let sample = sample_macos().unwrap();
        assert!((0.0..=100.0).contains(&sample.cpu_percent));
        assert!(sample.memory_percent > 0.0 && sample.memory_percent <= 100.0);
        assert!(sample.uptime_seconds > 0);
        assert!(sample.sampled_at.ends_with('Z'));
    }
}
