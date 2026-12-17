//! Agent 写 Office 文件的写前保护：先记写前基线（`pre_write`），记不下来就不写。

use std::future::Future;
use std::path::Path;

use crate::commands::error::SerializableError;
use crate::office_version::codes::OFFICE_PRE_WRITE_BASELINE_FAILED;
use crate::office_version::record_pre_write_baseline;

/// 有对话作用域时，先按需记写前基线再执行 `write`；基线失败直接返回
/// `OFFICE_PRE_WRITE_BASELINE_FAILED`，`write` 不会执行，原文件保持不变。
///
/// 没有 `thread_id`（编辑器人工保存）时不记基线，直接写。
pub(crate) async fn write_after_baseline<F, Fut, T>(
    user_root: &Path,
    thread_id: Option<&str>,
    target: &Path,
    tool_name: &str,
    write: F,
) -> Result<T, SerializableError>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T, SerializableError>>,
{
    if let Some(thread) = thread_id {
        ensure_pre_write_baseline(user_root, thread, target, tool_name)?;
    }
    write().await
}

fn ensure_pre_write_baseline(
    user_root: &Path,
    thread_id: &str,
    target: &Path,
    tool_name: &str,
) -> Result<(), SerializableError> {
    record_pre_write_baseline(user_root, thread_id, target, tool_name)
        .map(|_| ())
        .map_err(|e| {
            tracing::warn!(target: "office_version", "pre-write baseline failed: {e}");
            SerializableError::new(
                OFFICE_PRE_WRITE_BASELINE_FAILED,
                format!(
                    "写入前备份原文件失败，为避免丢失原内容本次未写入 {}: {e}",
                    target.display()
                ),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    const THREAD: &str = "thread-guard";
    const TOOL: &str = "office_docx";

    #[tokio::test]
    async fn baseline_failure_blocks_the_write() {
        let temp = tempfile::tempdir().expect("tempdir");
        // user_root 是个普通文件：版本目录建不出来，基线必然失败。
        let user_root = temp.path().join("not-a-dir");
        std::fs::write(&user_root, b"x").expect("blocker");
        let file = temp.path().join("doc.docx");
        std::fs::write(&file, b"original").expect("write");
        let called = AtomicBool::new(false);
        let (called_ref, file_ref) = (&called, &file);

        let err = write_after_baseline(&user_root, Some(THREAD), &file, TOOL, move || async move {
            called_ref.store(true, Ordering::SeqCst);
            std::fs::write(file_ref, b"agent")
                .map_err(|e| SerializableError::new("IO", e.to_string()))
        })
        .await
        .expect_err("baseline must fail");

        assert_eq!(err.code, OFFICE_PRE_WRITE_BASELINE_FAILED);
        assert!(!called.load(Ordering::SeqCst));
        assert_eq!(std::fs::read(&file).expect("read"), b"original");
    }

    #[tokio::test]
    async fn baseline_then_write_and_no_baseline_without_thread() {
        let temp = tempfile::tempdir().expect("tempdir");
        let user_root = temp.path().join("user");
        let file = temp.path().join("deck.pptx");
        std::fs::write(&file, b"original").expect("write");
        let path = file.to_string_lossy().to_string();

        write_after_baseline(&user_root, None, &file, TOOL, || async { Ok(()) })
            .await
            .expect("manual");
        assert!(crate::office_version::list_all_versions(&user_root, &path)
            .expect("list")
            .is_empty());

        let file_ref = &file;
        write_after_baseline(&user_root, Some(THREAD), &file, TOOL, move || async move {
            std::fs::write(file_ref, b"agent")
                .map_err(|e| SerializableError::new("IO", e.to_string()))
        })
        .await
        .expect("agent write");
        let versions = crate::office_version::list_versions(&user_root, THREAD, &path).expect("l");
        assert_eq!(versions.len(), 1);
        assert_eq!(std::fs::read(&file).expect("read"), b"agent");
    }
}
