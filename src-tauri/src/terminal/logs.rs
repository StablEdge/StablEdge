//! 工作区 terminal_log 文件：路径构造、打开与保留策略清理。
//!
//! 日志随 session 创建写入 `<workspace>/.stabledge/.cache/terminal_log/`，
//! kill 从不删日志（供失败诊断）；清理只在新建 session 前机会式执行，按
//! 「保留时长 + 目录总大小、最旧优先」淘汰非活跃日志。

use super::constants::{
    LOG_DIR_COMPONENTS, LOG_FILE_EXTENSION, LOG_RETENTION_MAX_AGE_SECS,
    LOG_RETENTION_MAX_TOTAL_BYTES, LOG_WRITE_QUEUE_CAPACITY, SESSION_LOG_HEADER_PREFIX,
};
use super::output::strip_ansi_for_log;
use super::types::{TerminalKind, TerminalOwner, TerminalShellKind};
use std::collections::HashSet;
use std::ffi::OsString;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::Arc;
use std::time::SystemTime;

/// session 日志的首行：创建方 / 后端 / shell / cwd。不写命令文本（可能含密钥，
/// 且 shell 回显本就会进日志）。
pub(super) fn session_log_header(
    owner: TerminalOwner,
    kind: TerminalKind,
    shell: TerminalShellKind,
    cwd: &str,
) -> String {
    format!(
        "{SESSION_LOG_HEADER_PREFIX} owner={} kind={} shell={} cwd={cwd}\n",
        wire_name(&owner),
        wire_name(&kind),
        wire_name(&shell)
    )
}

/// 与前端 / Sidecar 看到的 serde 名一致（`user`、`power_shell` …）。
fn wire_name(value: &impl serde::Serialize) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default()
}

pub(super) fn build_log_path(cwd: &Path, shell_id: &str) -> PathBuf {
    let mut dir = cwd.to_path_buf();
    for seg in LOG_DIR_COMPONENTS {
        dir.push(seg);
    }
    dir.join(format!("{shell_id}.{LOG_FILE_EXTENSION}"))
}

fn open_log_file(log_path: &Path) -> Option<std::fs::File> {
    if let Some(parent) = log_path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            tracing::warn!("terminal log dir create failed {}: {e}", parent.display());
            return None;
        }
    }
    std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(log_path)
        .map_err(|e| tracing::warn!("terminal log open failed {}: {e}", log_path.display()))
        .ok()
}

enum LogMessage {
    Data { bytes: Vec<u8>, dropped_before: u64 },
    Dropped(u64),
    Flush(SyncSender<()>),
}

/// PTY/SSH 输出热路径只做一次有界 `try_send`；ANSI 清理与磁盘写入由专用线程批量
/// 消费。队列满时不反压终端交互，丢弃量会在后续日志中留下稳定标记。
#[derive(Clone)]
pub(super) struct TerminalLogWriter {
    sender: SyncSender<LogMessage>,
    dropped_bytes: Arc<AtomicU64>,
}

impl TerminalLogWriter {
    pub(super) fn write(&self, bytes: &[u8]) {
        let dropped_before = self.dropped_bytes.swap(0, Ordering::AcqRel);
        let message = LogMessage::Data {
            bytes: bytes.to_vec(),
            dropped_before,
        };
        if let Err(TrySendError::Full(LogMessage::Data {
            bytes,
            dropped_before,
        })) = self.sender.try_send(message)
        {
            self.dropped_bytes.fetch_add(
                dropped_before.saturating_add(bytes.len() as u64),
                Ordering::AcqRel,
            );
        }
    }

    /// session 结束时允许阻塞监控线程，确保队列中已接受的数据写完并 flush。
    pub(super) fn flush(&self) {
        let dropped = self.dropped_bytes.swap(0, Ordering::AcqRel);
        if dropped > 0 && self.sender.send(LogMessage::Dropped(dropped)).is_err() {
            return;
        }
        let (ack_tx, ack_rx) = sync_channel(0);
        if self.sender.send(LogMessage::Flush(ack_tx)).is_ok() {
            let _ = ack_rx.recv();
        }
    }
}

pub(super) fn open_log_writer(log_path: &Path) -> Option<TerminalLogWriter> {
    let mut file = open_log_file(log_path)?;
    let (sender, receiver) = sync_channel(LOG_WRITE_QUEUE_CAPACITY);
    let dropped_bytes = Arc::new(AtomicU64::new(0));
    let thread_name = log_path
        .file_stem()
        .and_then(|value| value.to_str())
        .map(|value| format!("terminal-log-{value}"))
        .unwrap_or_else(|| "terminal-log".to_string());
    std::thread::Builder::new()
        .name(thread_name)
        .spawn(move || run_log_worker(&mut file, receiver))
        .map_err(|error| tracing::warn!("terminal log worker spawn failed: {error}"))
        .ok()?;
    Some(TerminalLogWriter {
        sender,
        dropped_bytes,
    })
}

fn run_log_worker(file: &mut std::fs::File, receiver: Receiver<LogMessage>) {
    let mut pending = Vec::new();
    while let Ok(first) = receiver.recv() {
        let mut flush_acks = Vec::new();
        append_log_message(first, &mut pending, &mut flush_acks);
        while let Ok(message) = receiver.try_recv() {
            append_log_message(message, &mut pending, &mut flush_acks);
        }
        if !pending.is_empty() {
            let _ = file.write_all(&pending);
            pending.clear();
        }
        if !flush_acks.is_empty() {
            let _ = file.flush();
            for ack in flush_acks {
                let _ = ack.send(());
            }
        }
    }
    let _ = file.flush();
}

fn append_log_message(
    message: LogMessage,
    pending: &mut Vec<u8>,
    flush_acks: &mut Vec<SyncSender<()>>,
) {
    match message {
        LogMessage::Data {
            bytes,
            dropped_before,
        } => {
            write_dropped_marker(pending, dropped_before);
            pending.extend_from_slice(&strip_ansi_for_log(&bytes));
        }
        LogMessage::Dropped(bytes) => write_dropped_marker(pending, bytes),
        LogMessage::Flush(ack) => flush_acks.push(ack),
    }
}

fn write_dropped_marker(writer: &mut impl std::io::Write, bytes: u64) {
    if bytes > 0 {
        let _ = writeln!(
            writer,
            "\n[stabledge terminal log dropped {bytes} bytes under backpressure]"
        );
    }
}

/// 按「保留时长 + 目录总大小上限、最旧优先」清理 terminal_log 历史日志。
/// 采用 `LOG_RETENTION_*` 常量阈值；跳过 `active` 中的活跃 session 日志。
pub(super) fn cleanup_log_dir(dir: &Path, active: &HashSet<OsString>) {
    cleanup_log_dir_with(
        dir,
        active,
        LOG_RETENTION_MAX_AGE_SECS,
        LOG_RETENTION_MAX_TOTAL_BYTES,
    );
}

/// `cleanup_log_dir` 的可注入阈值实现，便于单测以小阈值验证淘汰顺序。
/// 任何单文件删除失败都被忽略（best-effort，不影响新建 session）。
fn cleanup_log_dir_with(
    dir: &Path,
    active: &HashSet<OsString>,
    max_age_secs: u64,
    max_total_bytes: u64,
) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let now = SystemTime::now();
    // (path, age_secs, size_bytes)
    let mut files: Vec<(PathBuf, u64, u64)> = Vec::new();
    for ent in entries.flatten() {
        let path = ent.path();
        if path.extension().and_then(|e| e.to_str()) != Some(LOG_FILE_EXTENSION) {
            continue;
        }
        if path
            .file_name()
            .map(|n| active.contains(n))
            .unwrap_or(false)
        {
            continue;
        }
        let meta = match ent.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let age = meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        files.push((path, age, meta.len()));
    }

    // 1) 按保留时长删除过期日志。
    files.retain(|(path, age, _)| {
        if *age > max_age_secs {
            let _ = std::fs::remove_file(path);
            false
        } else {
            true
        }
    });

    // 2) 总大小仍超限时，最旧优先删除直至回落。
    let mut total: u64 = files.iter().map(|(_, _, size)| *size).sum();
    if total <= max_total_bytes {
        return;
    }
    files.sort_by_key(|(_, age, _)| std::cmp::Reverse(*age));
    for (path, _, size) in files {
        if total <= max_total_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn now_ms() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }

    fn write_log(dir: &Path, name: &str, size: u64, age_secs: u64) -> PathBuf {
        let path = dir.join(name);
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(size).unwrap();
        let when = SystemTime::now() - Duration::from_secs(age_secs);
        file.set_modified(when).unwrap();
        path
    }

    #[test]
    fn cleanup_keeps_active_and_evicts_oldest_first_over_size() {
        let dir =
            std::env::temp_dir().join(format!("term-log-size-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&dir).unwrap();

        let oldest = write_log(&dir, "term-1.txt", 100, 300);
        let middle = write_log(&dir, "term-2.txt", 100, 200);
        // newest 标记为活跃：即使最年轻也必须跳过，且不计入总量预算。
        let newest_active = write_log(&dir, "term-3.txt", 100, 100);
        // 非 .txt 文件不在 terminal_log 清理范围内。
        let foreign = dir.join("note.md");
        std::fs::write(&foreign, vec![0u8; 100]).unwrap();

        let mut active = HashSet::new();
        active.insert(OsString::from("term-3.txt"));

        // 候选总量 200（oldest+middle），上限 150 → 删最旧的 term-1 后回落到 100。
        cleanup_log_dir_with(&dir, &active, 10_000, 150);

        assert!(!oldest.exists(), "最旧日志应被淘汰");
        assert!(middle.exists(), "次旧日志在回落到上限内后应保留");
        assert!(newest_active.exists(), "活跃 session 日志必须跳过");
        assert!(foreign.exists(), "非 .txt 文件不应被触碰");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cleanup_removes_files_older_than_retention_age() {
        let dir =
            std::env::temp_dir().join(format!("term-log-age-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&dir).unwrap();

        let stale = write_log(&dir, "term-old.txt", 100, 1_000);
        let fresh = write_log(&dir, "term-new.txt", 100, 10);

        // 保留时长 100s：1000s 的过期删除，10s 的保留；总量上限设极大不触发二阶段。
        cleanup_log_dir_with(&dir, &HashSet::new(), 100, u64::MAX);

        assert!(!stale.exists(), "超过保留时长的日志应被删除");
        assert!(fresh.exists(), "保留时长内的日志应保留");

        std::fs::remove_dir_all(&dir).ok();
    }

    /// fs_guard 按 `SESSION_LOG_OWNER_AGENT` 判定归属，首行格式不能与它脱节。
    #[test]
    fn agent_header_carries_the_owner_marker() {
        let header = session_log_header(
            TerminalOwner::Agent,
            TerminalKind::Local,
            TerminalShellKind::Cmd,
            "x",
        );
        assert!(header.contains(super::super::constants::SESSION_LOG_OWNER_AGENT));
    }

    #[test]
    fn session_header_names_owner_kind_shell_and_cwd() {
        let header = session_log_header(
            TerminalOwner::User,
            TerminalKind::Local,
            TerminalShellKind::PowerShell,
            r"D:\proj",
        );
        assert_eq!(
            header,
            "[stabledge terminal] owner=user kind=local shell=power_shell cwd=D:\\proj\n"
        );
    }

    #[test]
    fn async_writer_flushes_sanitized_output() {
        let dir = std::env::temp_dir().join(format!(
            "term-log-writer-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let path = dir.join("session.txt");
        let writer = open_log_writer(&path).expect("writer");

        writer.write(b"\x1b[31mhello\x1b[0m\n");
        writer.flush();

        let content = std::fs::read_to_string(&path).expect("read flushed log");
        assert_eq!(content, "hello\n");
        drop(writer);
        std::thread::sleep(Duration::from_millis(10));
        std::fs::remove_dir_all(&dir).ok();
    }
}
