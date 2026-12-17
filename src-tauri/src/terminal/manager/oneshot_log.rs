//! oneshot 命令输出超限时的全文日志：与 persistent 日志同目录、同一保留策略。
//!
//! oneshot 回给模型的只是输出开头和末尾，被截掉的部分写到这里，Agent 再用只读文件工具
//! （text_file search / read）自行检索，见 `security::fs_guard` 的只读子树豁免。

use super::super::constants::{ONESHOT_LOG_ID_MAX_CHARS, ONESHOT_LOG_PREFIX};
use super::super::output::strip_ansi_for_log;
use super::*;
use std::path::Path;

impl TerminalSessionManager {
    /// 把一次 oneshot 的完整输出写入 `<log_root>/.stabledge/.cache/terminal_log/`，返回文件路径。
    /// `log_root` 是对话所属项目根，不是命令 cwd。
    ///
    /// 写入前按保留策略清理同目录旧日志（跳过活跃 session 的日志）。任何 IO 失败只记
    /// 日志并返回 `None`：落盘是诊断辅助，不能让命令本身失败。
    pub async fn write_oneshot_log(
        &self,
        log_root: &Path,
        call_id: Option<&str>,
        content: &str,
    ) -> Option<PathBuf> {
        let stem = format!("{ONESHOT_LOG_PREFIX}-{}", self.oneshot_log_id(call_id));
        let log_path = build_log_path(log_root, &stem);
        let dir = log_path.parent()?.to_path_buf();
        {
            let sessions = self.sessions.lock().await;
            cleanup_log_dir(&dir, &active_log_names_in(&sessions, &dir));
        }
        let bytes = strip_ansi_for_log(content.as_bytes());
        let written = async {
            tokio::fs::create_dir_all(&dir).await?;
            tokio::fs::write(&log_path, bytes).await
        }
        .await;
        match written {
            Ok(()) => Some(log_path),
            Err(error) => {
                tracing::warn!("oneshot log write failed {}: {error}", log_path.display());
                None
            }
        }
    }

    fn oneshot_log_id(&self, call_id: Option<&str>) -> String {
        let sanitized = sanitize_log_id(call_id.unwrap_or_default());
        if sanitized.is_empty() {
            let seq = self.seq.fetch_add(1, Ordering::SeqCst);
            format!("{}-{seq}", now_ms())
        } else {
            sanitized
        }
    }
}

/// 调用 id 来自 Sidecar，进文件名前只留安全字符，杜绝路径分隔符与 `..`。
pub(super) fn sanitize_log_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(ONESHOT_LOG_ID_MAX_CHARS)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_separators_and_traversal() {
        assert_eq!(sanitize_log_id("call_ab-12"), "call_ab-12");
        assert_eq!(sanitize_log_id("../..\\x/y:z"), "xyz");
        assert_eq!(sanitize_log_id(""), "");
        assert_eq!(
            sanitize_log_id(&"a".repeat(ONESHOT_LOG_ID_MAX_CHARS + 10)).len(),
            ONESHOT_LOG_ID_MAX_CHARS
        );
    }
}
