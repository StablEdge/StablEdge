//! 按路径保存（设计 11.2 / 附录 A.7）的两件宿主侧小事：
//! - 底稿指纹：编辑器带来的 `base_hash` 和磁盘当前内容不一致就返回 `OFFICE_XLSX_BASE_CHANGED`，不写盘；
//! - 临时输出：worker 写到 `<tmpDir>/save/<uuid>.xlsx`，宿主读回后删掉（出错也删）。
//!
//! tmpDir 是存储域 `user.office_xlsx_tmp`，只经 `office_worker::xlsx_tmp::ensure_xlsx_tmp_dir` 取（含启动清理）。

use std::path::{Path, PathBuf};

use crate::commands::error::SerializableError;

use super::super::types::codes;
use super::super::worker_codes::OFFICE_XLSX_BASE_CHANGED;
use super::super::xlsx_tmp::ensure_xlsx_tmp_dir;

const SAVE_SUBDIR: &str = "save";

fn io_failed(e: std::io::Error) -> SerializableError {
    SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string())
}

/// `base_hash` 为空（Agent 保存、旧前端）不核对；文件已不存在也算变了。
pub(super) fn check_base_hash(
    expected: Option<&str>,
    current: Option<&str>,
) -> Result<(), SerializableError> {
    match expected {
        Some(want) if !current.is_some_and(|have| have.eq_ignore_ascii_case(want)) => {
            Err(SerializableError::new(
                OFFICE_XLSX_BASE_CHANGED,
                "the workbook on disk changed since it was opened",
            ))
        }
        _ => Ok(()),
    }
}

/// worker 的临时输出文件；离开作用域时删掉。
pub(super) struct SaveOutput {
    path: PathBuf,
}

impl SaveOutput {
    pub(super) async fn create(user_root: &Path) -> Result<Self, SerializableError> {
        let dir = ensure_xlsx_tmp_dir(user_root).await?.join(SAVE_SUBDIR);
        tokio::fs::create_dir_all(&dir).await.map_err(io_failed)?;
        Ok(Self {
            path: dir.join(format!("{}.xlsx", uuid::Uuid::new_v4())),
        })
    }

    pub(super) fn path_string(&self) -> String {
        self.path.to_string_lossy().to_string()
    }

    pub(super) async fn read(&self) -> Result<Vec<u8>, SerializableError> {
        tokio::fs::read(&self.path).await.map_err(io_failed)
    }
}

impl Drop for SaveOutput {
    fn drop(&mut self) {
        if let Err(e) = std::fs::remove_file(&self.path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(target: "office_xlsx", "temp output cleanup failed: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::types::XlsxApplyChangeSetParams;
    use super::super::OfficeSaveXlsxRequest;
    use super::*;

    #[test]
    fn base_hash_is_optional_and_path_params_omit_base64() {
        let req: OfficeSaveXlsxRequest = serde_json::from_value(serde_json::json!({
            "path": "book.xlsx", "data_url": null, "thread_id": null, "action_name": null,
            "change_set": {"doc_kind": "xlsx", "ops": []}
        }))
        .expect("request");
        assert!(req.base_hash.is_none());
        let params = XlsxApplyChangeSetParams {
            xlsx_base64: None,
            xlsx_path: Some("D:/a.xlsx".into()),
            output_path: Some("D:/tmp/save/x.xlsx".into()),
            change_set: req.change_set,
        };
        let wire = serde_json::to_value(&params).expect("serialize");
        assert!(wire.get("xlsx_base64").is_none());
        assert_eq!(wire["output_path"], "D:/tmp/save/x.xlsx");
    }

    #[test]
    fn base_hash_mismatch_or_missing_file_is_base_changed() {
        assert!(check_base_hash(None, None).is_ok());
        assert!(check_base_hash(Some("ab12"), Some("AB12")).is_ok());
        for current in [Some("cd34"), None] {
            let err = check_base_hash(Some("ab12"), current).expect_err("changed");
            assert_eq!(err.code, OFFICE_XLSX_BASE_CHANGED);
        }
    }

    #[tokio::test]
    async fn save_output_lives_under_tmp_save_dir_and_is_removed_on_drop() {
        let temp = tempfile::tempdir().expect("tempdir");
        let output = SaveOutput::create(temp.path()).await.expect("create");
        let path = PathBuf::from(output.path_string());
        assert_eq!(
            path.parent().expect("parent"),
            temp.path().join("cache/office_xlsx_tmp/save")
        );
        std::fs::write(&path, b"x").expect("write");
        assert_eq!(output.read().await.expect("read"), b"x");
        drop(output);
        assert!(!path.exists());
    }
}
