//! `exit-history.jsonl` 与 `session.json` 的读写。全部 best-effort：读失败按空处理，
//! 坏行跳过；改写走「临时文件 + rename」，避免半截文件。

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use super::exit_constants::{EXIT_HISTORY_READ_MAX_BYTES, TMP_SUFFIX};
use super::exit_record::{ExitRecord, SessionMarker};

/// 读取全部可解析记录（按文件顺序）。文件过大时只读尾部 [`EXIT_HISTORY_READ_MAX_BYTES`]。
pub(super) fn read_history(path: &Path) -> Vec<ExitRecord> {
    read_tail_text(path, EXIT_HISTORY_READ_MAX_BYTES)
        .map(|text| {
            text.lines()
                .filter(|line| !line.trim().is_empty())
                .filter_map(|line| serde_json::from_str::<ExitRecord>(line).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn read_tail_text(path: &Path, max_bytes: u64) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let truncated = len > max_bytes;
    if truncated {
        file.seek(SeekFrom::Start(len - max_bytes))?;
    }
    let mut bytes = Vec::new();
    file.take(max_bytes).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if !truncated {
        return Ok(text);
    }
    // 从中间截入时第一行是半行，丢掉。
    Ok(text
        .split_once('\n')
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_default())
}

/// 追加一条记录（一行 JSON）。
pub(super) fn append_record(path: &Path, record: &ExitRecord) -> std::io::Result<()> {
    let line = serde_json::to_string(record).map_err(std::io::Error::other)?;
    append_line(path, &line)
}

/// 追加一行原文；一次 `write_all` 写完整行，panic hook 内也走这里。
pub(super) fn append_line(path: &Path, line: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    let mut buf = String::with_capacity(line.len() + 1);
    buf.push_str(line);
    buf.push('\n');
    file.write_all(buf.as_bytes())
}

/// 只保留最后 `max` 条。
pub(super) fn keep_last(mut records: Vec<ExitRecord>, max: usize) -> Vec<ExitRecord> {
    if records.len() > max {
        let excess = records.len() - max;
        records.drain(..excess);
    }
    records
}

/// 用给定记录整体改写历史文件（原子替换）。
pub(super) fn rewrite_history(path: &Path, records: &[ExitRecord]) -> std::io::Result<()> {
    let mut body = String::new();
    for record in records {
        body.push_str(&serde_json::to_string(record).map_err(std::io::Error::other)?);
        body.push('\n');
    }
    write_atomic(path, body.as_bytes())
}

pub(super) fn read_marker(path: &Path) -> Option<SessionMarker> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// 标记文件存在但内容损坏时也算「上次没有干净退出」。
pub(super) fn marker_exists(path: &Path) -> bool {
    path.is_file()
}

pub(super) fn write_marker(path: &Path, marker: &SessionMarker) -> std::io::Result<()> {
    let body = serde_json::to_vec(marker).map_err(std::io::Error::other)?;
    write_atomic(path, &body)
}

pub(super) fn remove_marker(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = tmp_path(path);
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

fn tmp_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(TMP_SUFFIX);
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crash::exit_record::{ExitReason, ExitRecordKind};
    use tempfile::tempdir;

    fn record(i: usize) -> ExitRecord {
        ExitRecord::new(
            ExitRecordKind::SessionEnd,
            ExitReason::Normal,
            format!("t{i}"),
            &format!("s{i}"),
            "1.0.0",
        )
    }

    #[test]
    fn append_then_read_round_trips_and_skips_bad_lines() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("logs").join("exit-history.jsonl");
        append_record(&path, &record(1)).expect("append");
        append_line(&path, "{not json").expect("append bad");
        append_record(&path, &record(2)).expect("append");
        let records = read_history(&path);
        assert_eq!(records, vec![record(1), record(2)]);
    }

    #[test]
    fn missing_history_reads_empty() {
        let dir = tempdir().expect("tempdir");
        assert!(read_history(&dir.path().join("absent.jsonl")).is_empty());
    }

    #[test]
    fn keep_last_rolls_to_max_and_rewrite_persists() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("exit-history.jsonl");
        let all: Vec<ExitRecord> = (0..8).map(record).collect();
        let kept = keep_last(all, 3);
        assert_eq!(kept, vec![record(5), record(6), record(7)]);
        rewrite_history(&path, &kept).expect("rewrite");
        assert_eq!(read_history(&path), kept);
        assert!(!tmp_path(&path).exists(), "tmp file must be renamed away");
    }

    #[test]
    fn oversized_history_reads_only_whole_tail_lines() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("exit-history.jsonl");
        for i in 0..40 {
            append_record(&path, &record(i)).expect("append");
        }
        let text = read_tail_text(&path, 200).expect("tail");
        assert!(text.len() <= 200);
        let parsed: Vec<ExitRecord> = text
            .lines()
            .map(|line| serde_json::from_str(line).expect("each tail line is whole"))
            .collect();
        assert_eq!(parsed.last(), Some(&record(39)));
    }

    #[test]
    fn marker_write_read_remove() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("session.json");
        let marker = SessionMarker {
            session: "s".into(),
            started_at: "t".into(),
            version: "1".into(),
            pid: 7,
        };
        write_marker(&path, &marker).expect("write");
        assert_eq!(read_marker(&path), Some(marker));
        remove_marker(&path).expect("remove");
        assert!(!marker_exists(&path));
        remove_marker(&path).expect("removing an absent marker is ok");
    }
}
