//! crash 报告原子落盘（P7-7 PR-F 拆分）。
//!
//! 文件名格式 `host-panic-<UTC YYYYMMDDTHHMMSSmmmZ>-<seq:04>.log`，
//! 同进程内单调递增 `CRASH_FILE_SEQUENCE` + `OpenOptions::create_new(true)`
//! 联手保证同毫秒并发 panic 写入互不覆盖。详见 `write_report_in` 的
//! 文档与 `write_report_in_does_not_overwrite_within_same_millisecond`
//! 回归测试。

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use super::paths;

/// 进程内 crash 文件序号，用于同毫秒并发 panic 的文件名去重。
///
/// `AtomicU32` 单调递增；`Relaxed` 序就够——本号只参与文件名构造、
/// 不参与跨线程同步。即便多个线程同时 panic，每个线程取到的 seq
/// 一定唯一，配合 `OpenOptions::create_new(true)` 就不会互相覆盖。
static CRASH_FILE_SEQUENCE: AtomicU32 = AtomicU32::new(0);

/// 单次 [`write_report_in`] 调用允许的命名冲突重试上限。
///
/// 触顶意味着同进程毫秒内出现了大量并发 panic + 时钟回退或被冻结；
/// 这个量级远超单实例宿主的真实负载，触顶后向上抛错由 caller 兜底
/// `eprintln!`，不会再造成额外 panic 递归。
const CRASH_FILENAME_MAX_RETRIES: u32 = 64;

/// 把脱敏后的报告写到指定目录。
///
/// 文件名格式 `host-panic-<UTC YYYYMMDDTHHMMSSmmmZ>-<seq:04>.log`：
///
/// - `<UTC stamp>` 毫秒精度，便于按时序排序；
/// - `<seq:04>` 由 [`CRASH_FILE_SEQUENCE`] 在进程内单调取号，0001 起
///   保证同毫秒内的多个 panic 不会因 `File::create` 覆盖前者而丢失
///   现场。
///
/// 写入采用 `OpenOptions::create_new(true)`：极端时序下若两个线程都
/// 抢到同一秒同一毫秒同一 seq（理论上不可能，但容错），后到的会拿到
/// `AlreadyExists`，循环重试一轮换毫秒戳 + 新 seq；最多重试
/// [`CRASH_FILENAME_MAX_RETRIES`] 次，仍失败则把 io 错误抛回 caller。
pub(super) fn write_report_in(dir: &Path, content: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;

    let mut last_err: Option<std::io::Error> = None;
    for _ in 0..CRASH_FILENAME_MAX_RETRIES {
        let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%S%3fZ").to_string();
        let seq = CRASH_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let filename = format!(
            "{}{}-{:04}.{}",
            paths::HOST_PANIC_PREFIX,
            stamp,
            seq % 10_000,
            paths::LOG_EXTENSION
        );
        let path = dir.join(filename);
        match std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(content.as_bytes())?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                last_err = Some(e);
                continue;
            }
            Err(e) => return Err(e),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "exhausted crash filename collision retries",
        )
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn write_report_in_creates_host_panic_log_file() {
        let dir = tempdir().expect("tempdir");
        let target = dir.path().join("logs").join("crash");
        let path = write_report_in(&target, "hello-stabledge-crash").expect("write");

        assert!(path.exists(), "crash file should be written: {:?}", path);
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .expect("filename utf-8");
        assert!(
            name.starts_with(paths::HOST_PANIC_PREFIX),
            "filename `{name}` must start with `{}`",
            paths::HOST_PANIC_PREFIX
        );
        let dot_log = format!(".{}", paths::LOG_EXTENSION);
        assert!(
            name.ends_with(&dot_log),
            "filename `{name}` must end with `{dot_log}`"
        );

        let body = std::fs::read_to_string(&path).expect("read crash file");
        assert_eq!(body, "hello-stabledge-crash");

        // 父目录应当被自动创建，验证 `create_dir_all` 链路。
        assert!(target.is_dir(), "crash dir must exist: {:?}", target);
    }

    /// 评审 §3 回归：同毫秒内多次写入必须各自落盘、互不覆盖。
    ///
    /// 旧实现 `File::create` 在同毫秒戳冲突时会静默覆盖前者；
    /// 新实现通过 `CRASH_FILE_SEQUENCE` + `create_new(true)` 让同毫秒
    /// 文件名永远不同。
    #[test]
    fn write_report_in_does_not_overwrite_within_same_millisecond() {
        let dir = tempdir().expect("tempdir");
        let target = dir.path().join("crash");

        // 紧密连续 5 次写入，必然有部分落在同一毫秒。
        let mut written: Vec<PathBuf> = Vec::with_capacity(5);
        for i in 0..5 {
            let body = format!("crash-body-{i}");
            let path = write_report_in(&target, &body).expect("write");
            written.push(path);
        }

        // 文件路径必须全部相异 —— 即使同毫秒戳，seq 也保证唯一。
        let unique: std::collections::HashSet<_> = written.iter().collect();
        assert_eq!(
            unique.len(),
            written.len(),
            "crash files collided within the same millisecond: {:?}",
            written
        );

        // 每份内容必须能完整读回，未被后续写入覆盖。
        for (i, path) in written.iter().enumerate() {
            let body = std::fs::read_to_string(path).expect("read crash file");
            assert_eq!(
                body,
                format!("crash-body-{i}"),
                "crash file `{}` content was overwritten",
                path.display()
            );
        }
    }

    /// 锁值：文件名前缀 / 扩展名 / seq 宽度三件套必须保持稳定。
    ///
    /// 这条测试的存在意义：若任何人改了 [`write_report_in`] 里的格式串，
    /// 必须显式跨过本断言；同时下游"按 `host-panic-` 前缀枚举 crash
    /// 文件"的工具（含子进程冒烟测试）依赖
    /// 这个不变量。
    #[test]
    fn crash_filename_layout_lock_values() {
        let dir = tempdir().expect("tempdir");
        let path = write_report_in(dir.path(), "x").expect("write");
        let name = path.file_name().and_then(|n| n.to_str()).expect("utf8");

        // host-panic-<stamp>-<4digit seq>.log
        assert!(name.starts_with(paths::HOST_PANIC_PREFIX));
        assert!(name.ends_with(&format!(".{}", paths::LOG_EXTENSION)));
        let stem = name
            .strip_prefix(paths::HOST_PANIC_PREFIX)
            .and_then(|s| s.strip_suffix(&format!(".{}", paths::LOG_EXTENSION)))
            .expect("strip prefix/suffix");
        let (_stamp, seq) = stem.rsplit_once('-').expect("seq separator `-`");
        assert_eq!(seq.len(), 4, "seq must be zero-padded 4 digits: {seq}");
        assert!(
            seq.chars().all(|c| c.is_ascii_digit()),
            "seq must be numeric: {seq}"
        );
    }
}
