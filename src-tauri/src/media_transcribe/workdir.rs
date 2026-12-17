//! 任务临时目录与分段清单。
//!
//! 每个任务一个 `<系统临时目录>/stabledge-media-transcribe/<uuid>/`，放转码后的分段文件；
//! [`JobDir`] 被丢弃时整个删掉（含取消、出错）。宿主异常退出留下的目录，在下一次开任务时
//! 按修改时间清理（[`sweep_stale`]）。分段音频只在这里出现，不进日志。

use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use super::constants::{SEGMENT_FILE_STEM, SEGMENT_LIST_FILE, TEMP_ROOT_DIR, TEMP_STALE_AGE};

/// 分段清单（csv）每行三列：文件名、起点秒、终点秒。
const LIST_FIELD_SEPARATOR: char = ',';

pub(crate) struct JobDir {
    path: PathBuf,
}

impl JobDir {
    /// 在 `temp_root`（通常是系统临时目录）下建一个新的任务目录。
    pub(crate) fn create(temp_root: &Path) -> std::io::Result<Self> {
        let path = temp_root
            .join(TEMP_ROOT_DIR)
            .join(uuid::Uuid::new_v4().simple().to_string());
        std::fs::create_dir_all(&path)?;
        Ok(Self { path })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for JobDir {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(%error, "media transcribe temp dir cleanup failed");
            }
        }
    }
}

/// 清掉 `temp_root/stabledge-media-transcribe/` 下修改时间早于 [`TEMP_STALE_AGE`] 的任务目录。
pub(crate) fn sweep_stale(temp_root: &Path) {
    let Ok(entries) = std::fs::read_dir(temp_root.join(TEMP_ROOT_DIR)) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let stale = meta
            .modified()
            .ok()
            .and_then(|at| now.duration_since(at).ok())
            .is_some_and(|age| age > TEMP_STALE_AGE);
        if meta.is_dir() && stale {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// 一个分段文件和它在原文件里的起止时间（秒）。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SegmentFile {
    pub path: PathBuf,
    pub start_secs: f64,
    pub end_secs: f64,
}

/// 读 segment muxer 写的 csv 清单；只接受本目录下、以分段前缀开头的纯文件名，按起点排序。
pub(crate) fn read_segment_list(dir: &Path) -> std::io::Result<Vec<SegmentFile>> {
    let text = std::fs::read_to_string(dir.join(SEGMENT_LIST_FILE))?;
    Ok(parse_segment_list(dir, &text))
}

pub(crate) fn parse_segment_list(dir: &Path, text: &str) -> Vec<SegmentFile> {
    let mut segments: Vec<SegmentFile> = text
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.trim().split(LIST_FIELD_SEPARATOR).collect();
            let [name, start, end] = fields.as_slice() else {
                return None;
            };
            if !is_plain_segment_name(name) {
                return None;
            }
            Some(SegmentFile {
                path: dir.join(name),
                start_secs: start.trim().parse().ok().filter(|s: &f64| s.is_finite())?,
                end_secs: end.trim().parse().ok().filter(|s: &f64| s.is_finite())?,
            })
        })
        .collect();
    segments.sort_by(|a, b| a.start_secs.total_cmp(&b.start_secs));
    segments
}

fn is_plain_segment_name(name: &str) -> bool {
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
        && name.starts_with(SEGMENT_FILE_STEM)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segment_list_is_parsed_sorted_and_sanitized() {
        let dir = Path::new("job");
        let text = "segment_00001.opus,600.020000,1200.000000\n\
                    segment_00000.opus,0.000000,600.020000\n\
                    ../evil.opus,0,1\n\
                    other.opus,0,1\n\
                    segment_00002.opus,abc,1\n\
                    garbage\n";
        let segments = parse_segment_list(dir, text);
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].path, dir.join("segment_00000.opus"));
        assert_eq!(segments[0].start_secs, 0.0);
        assert_eq!(segments[1].start_secs, 600.02);
    }

    #[test]
    fn job_dir_is_removed_on_drop_and_stale_sweep_keeps_fresh_dirs() {
        let root = tempfile::tempdir().unwrap();
        let path = {
            let job = JobDir::create(root.path()).unwrap();
            std::fs::write(job.path().join("segment_00000.opus"), b"x").unwrap();
            job.path().to_path_buf()
        };
        assert!(!path.exists());
        let fresh = JobDir::create(root.path()).unwrap();
        sweep_stale(root.path());
        assert!(fresh.path().exists());
    }
}
