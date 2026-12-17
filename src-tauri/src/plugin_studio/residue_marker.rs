//! 预览残留标记：切账号当场清理没清干净时，在**旧账号自己的** `<user_root>/cache/` 下留一个
//! 小 JSON，记下时间与失败步骤名，供排查和后续诊断读取；该账号下次登录时清扫成功即删除。
//!
//! 标记放在 `cache/` 下、`studio-preview/` 之外：整账号清理会删掉 `studio-preview/`，
//! 标记不能跟着没。
//! 内容只有毫秒时间戳与固定步骤名，不写路径、账号标识或错误原文。标记读写失败只记日志，
//! 不影响切换与清扫。

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::teardown::TeardownReport;

/// `<user_root>/cache/` 下的残留标记文件名。
pub(super) const PREVIEW_RESIDUE_MARKER_FILE: &str = "studio-preview-residue.json";

/// 残留标记的内容。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PreviewResidueMarker {
    /// 写标记的时间（Unix 毫秒）。
    pub recorded_at_ms: i64,
    /// 没清掉的步骤固定名（`teardown::TeardownStep::as_str`）。
    pub failed_steps: Vec<String>,
}

pub(super) fn marker_path(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::CACHE)
        .join(PREVIEW_RESIDUE_MARKER_FILE)
}

/// 只读：该账号是否有上次切账号留下、待下次登录兜底的预览残留；有则返回标记内容。
/// 标记存在但内容读不出时仍视为有残留，字段留空。
///
/// 现在有两处在读它：清扫开始时记兜底日志；`diag/studio_residue.rs` 把残留摘要写进诊断日志包
/// （靠上面「读不出时字段留空」判读取失败）。不要当成死代码删掉。
pub(crate) fn pending_preview_residue(user_root: &Path) -> Option<PreviewResidueMarker> {
    match std::fs::read(marker_path(user_root)) {
        Ok(bytes) => Some(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(_) => Some(PreviewResidueMarker::default()),
    }
}

/// 切账号整账号清理之后同步标记：还有失败就（覆盖）写，清干净就删掉旧标记。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) fn sync_after_switch(user_root: &Path, report: &TeardownReport) {
    if report.is_clean() {
        remove_marker(user_root);
        return;
    }
    if let Err(error) = write_marker(user_root, &report.step_names()) {
        tracing::error!(
            error = %error,
            failed_steps = ?report.step_names(),
            "plugin_studio.preview_residue_marker_write_failed"
        );
    }
}

/// 删除标记；不存在视为成功，其余失败只记日志。
pub(super) fn remove_marker(user_root: &Path) {
    match std::fs::remove_file(marker_path(user_root)) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => tracing::error!(
            error = %error,
            "plugin_studio.preview_residue_marker_remove_failed"
        ),
    }
}

#[cfg_attr(feature = "me", allow(dead_code))]
fn write_marker(user_root: &Path, failed_steps: &[&str]) -> std::io::Result<()> {
    let marker = PreviewResidueMarker {
        recorded_at_ms: chrono::Utc::now().timestamp_millis(),
        failed_steps: failed_steps.iter().map(|step| (*step).to_owned()).collect(),
    };
    let bytes = serde_json::to_vec(&marker).map_err(std::io::Error::other)?;
    let path = marker_path(user_root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_residue_reads_back_what_was_written() {
        let root = tempfile::tempdir().expect("root");
        assert_eq!(pending_preview_residue(root.path()), None);
        write_marker(root.path(), &["preview_rows"]).expect("write");
        let marker = pending_preview_residue(root.path()).expect("marker");
        assert_eq!(marker.failed_steps, ["preview_rows"]);
        assert!(marker.recorded_at_ms > 0);
        remove_marker(root.path());
        assert_eq!(pending_preview_residue(root.path()), None);
    }

    #[test]
    fn unreadable_marker_still_counts_as_pending() {
        let root = tempfile::tempdir().expect("root");
        let path = marker_path(root.path());
        std::fs::create_dir_all(path.parent().expect("parent")).expect("cache dir");
        std::fs::write(&path, b"not json").expect("garbage");
        assert_eq!(
            pending_preview_residue(root.path()),
            Some(PreviewResidueMarker::default())
        );
    }

    #[test]
    fn marker_lives_outside_the_preview_cache_root() {
        let root = tempfile::tempdir().expect("root");
        let cache_root = super::super::teardown::preview_cache_root(root.path());
        assert!(!marker_path(root.path()).starts_with(&cache_root));
        assert!(marker_path(root.path()).starts_with(root.path()));
    }
}
