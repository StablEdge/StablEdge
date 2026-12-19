//! Linux 上的系统指标采样：读 `/proc/stat`、`/proc/meminfo`、`/proc/uptime`。
//!
//! 口径和 Windows 那份（`system_metrics.rs` 的 `sample_windows`）对齐：CPU 是和上一次采样之间的
//! 平均占用，所以应用启动后第一次采样是 0；内存是「总量减可用」占总量的比例。

use std::sync::Mutex;

use super::system_metrics::SystemMetricsSample;

const PROC_STAT: &str = "/proc/stat";
const PROC_MEMINFO: &str = "/proc/meminfo";
const PROC_UPTIME: &str = "/proc/uptime";

/// `/proc/stat` 里汇总所有核的那一行的行首。各核自己的行是 `cpu0`、`cpu1`……，不取。
const CPU_TOTAL_LABEL: &str = "cpu";
/// 汇总行里计入总时间的列数：user、nice、system、idle、iowait、irq、softirq、steal。
/// 再往后的 guest、guest_nice 内核已经算进 user、nice 里了，再加就重复。
const CPU_COUNTED_FIELDS: usize = 8;
/// 至少要有到 idle 为止的 4 列，少于这个数就当读不懂。
const CPU_REQUIRED_FIELDS: usize = 4;
const CPU_IDLE_FIELD: usize = 3;
/// 等磁盘的时间也算空闲；很老的内核没有这一列，没有就按 0。
const CPU_IOWAIT_FIELD: usize = 4;

const MEMINFO_TOTAL_KEY: &str = "MemTotal:";
const MEMINFO_AVAILABLE_KEY: &str = "MemAvailable:";

const PERCENT_FULL: f64 = 100.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CpuTimes {
    idle: u64,
    total: u64,
}

pub(super) fn sample_linux() -> Result<SystemMetricsSample, String> {
    static PREVIOUS_CPU: Mutex<Option<CpuTimes>> = Mutex::new(None);

    let current =
        parse_cpu_times(&read_proc(PROC_STAT)?).ok_or_else(|| unexpected_content(PROC_STAT))?;
    let memory_percent = parse_memory_percent(&read_proc(PROC_MEMINFO)?)
        .ok_or_else(|| unexpected_content(PROC_MEMINFO))?;
    let uptime_seconds = parse_uptime_seconds(&read_proc(PROC_UPTIME)?)
        .ok_or_else(|| unexpected_content(PROC_UPTIME))?;

    // 三样都读到了才更新「上一次」，免得一次失败的采样把下一次的 CPU 占用算歪。
    let cpu_percent = PREVIOUS_CPU
        .lock()
        .map_err(|_| "CPU sample state is unavailable".to_string())?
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

fn read_proc(path: &str) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|error| format!("read {path} failed: {error}"))
}

fn unexpected_content(path: &str) -> String {
    format!("unexpected content in {path}")
}

fn parse_cpu_times(stat: &str) -> Option<CpuTimes> {
    let line = stat
        .lines()
        .find(|line| line.split_ascii_whitespace().next() == Some(CPU_TOTAL_LABEL))?;
    let ticks = line
        .split_ascii_whitespace()
        .skip(1)
        .take(CPU_COUNTED_FIELDS)
        .map(str::parse::<u64>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if ticks.len() < CPU_REQUIRED_FIELDS {
        return None;
    }
    let iowait = ticks.get(CPU_IOWAIT_FIELD).copied().unwrap_or(0);
    Some(CpuTimes {
        idle: ticks[CPU_IDLE_FIELD].saturating_add(iowait),
        total: ticks
            .iter()
            .fold(0_u64, |sum, value| sum.saturating_add(*value)),
    })
}

/// 两次采样之间的占用百分比；两次之间计数没有前进（比如连着调了两次）时没有可算的，返回 `None`。
fn cpu_percent_between(before: CpuTimes, current: CpuTimes) -> Option<f64> {
    let total = current.total.saturating_sub(before.total);
    let idle = current.idle.saturating_sub(before.idle);
    (total > 0).then(|| {
        (PERCENT_FULL * total.saturating_sub(idle) as f64 / total as f64).clamp(0.0, PERCENT_FULL)
    })
}

fn meminfo_value(meminfo: &str, key: &str) -> Option<u64> {
    meminfo.lines().find_map(|line| {
        let mut columns = line.split_ascii_whitespace();
        if columns.next()? != key {
            return None;
        }
        columns.next()?.parse().ok()
    })
}

fn parse_memory_percent(meminfo: &str) -> Option<f64> {
    let total = meminfo_value(meminfo, MEMINFO_TOTAL_KEY)?;
    let available = meminfo_value(meminfo, MEMINFO_AVAILABLE_KEY)?;
    if total == 0 {
        return Some(0.0);
    }
    Some(
        (PERCENT_FULL * total.saturating_sub(available) as f64 / total as f64)
            .clamp(0.0, PERCENT_FULL),
    )
}

fn parse_uptime_seconds(uptime: &str) -> Option<u64> {
    let seconds: f64 = uptime.split_ascii_whitespace().next()?.parse().ok()?;
    (seconds.is_finite() && seconds >= 0.0).then_some(seconds as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOLERANCE: f64 = 1e-9;

    #[test]
    fn cpu_total_row_is_parsed_and_per_core_rows_are_skipped() {
        let stat = "cpu0 1 1 1 1 1 1 1 1 0 0\n\
                    cpu  100 20 30 800 50 0 0 0 5 7\n\
                    cpu1 9 9 9 9 9 9 9 9 0 0\n\
                    intr 12345 0 0\n";
        // guest、guest_nice（5、7）不计入总时间；空闲 = idle 800 + iowait 50。
        assert_eq!(
            parse_cpu_times(stat),
            Some(CpuTimes {
                idle: 850,
                total: 1_000,
            })
        );
    }

    #[test]
    fn cpu_row_without_iowait_still_parses() {
        assert_eq!(
            parse_cpu_times("cpu 1 2 3 4\n"),
            Some(CpuTimes { idle: 4, total: 10 })
        );
    }

    #[test]
    fn unreadable_cpu_rows_are_rejected() {
        assert_eq!(parse_cpu_times(""), None);
        assert_eq!(parse_cpu_times("cpu0 1 2 3 4 5 6 7 8\n"), None);
        assert_eq!(parse_cpu_times("cpu 1 2 3\n"), None);
        assert_eq!(parse_cpu_times("cpu 1 2 x 4 5 6 7 8\n"), None);
    }

    #[test]
    fn cpu_percent_is_the_busy_share_between_two_samples() {
        let before = CpuTimes {
            idle: 850,
            total: 1_000,
        };
        let current = CpuTimes {
            idle: 900,
            total: 1_200,
        };
        let percent = cpu_percent_between(before, current).unwrap();
        assert!((percent - 75.0).abs() < TOLERANCE);
        assert_eq!(cpu_percent_between(current, current), None);
        // 空闲计数往回走（内核文档说 iowait 可能变小）时按没有空闲算，不出负数也不超过 100。
        let idle_went_back = CpuTimes {
            idle: 800,
            total: 1_100,
        };
        let percent = cpu_percent_between(before, idle_went_back).unwrap();
        assert!((percent - PERCENT_FULL).abs() < TOLERANCE);
    }

    #[test]
    fn memory_percent_is_total_minus_available() {
        let meminfo = "MemTotal:       16000 kB\n\
                       MemFree:          100 kB\n\
                       MemAvailable:    4000 kB\n";
        let percent = parse_memory_percent(meminfo).unwrap();
        assert!((percent - 75.0).abs() < TOLERANCE);
        assert_eq!(parse_memory_percent("MemTotal: 16000 kB\n"), None);
        assert_eq!(
            parse_memory_percent("MemTotal: 0 kB\nMemAvailable: 0 kB\n"),
            Some(0.0)
        );
    }

    #[test]
    fn uptime_takes_the_first_column_as_whole_seconds() {
        assert_eq!(parse_uptime_seconds("12345.67 54321.00\n"), Some(12_345));
        assert_eq!(parse_uptime_seconds(""), None);
        assert_eq!(parse_uptime_seconds("soon\n"), None);
        assert_eq!(parse_uptime_seconds("-1.0 0.0\n"), None);
    }

    #[test]
    fn live_sample_is_bounded_and_uses_system_uptime() {
        let _first = sample_linux().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let sample = sample_linux().unwrap();
        assert!((0.0..=PERCENT_FULL).contains(&sample.cpu_percent));
        assert!((0.0..=PERCENT_FULL).contains(&sample.memory_percent));
        assert!(sample.uptime_seconds > 0);
        assert!(sample.sampled_at.ends_with('Z'));
    }
}
