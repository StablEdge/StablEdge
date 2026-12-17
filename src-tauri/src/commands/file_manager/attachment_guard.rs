//! 对话输入附件落点的 `thread_id` 校验（Q161⑧）。
//!
//! `thread_in_dir` 只做 `conversations_dir.join(thread_id).join("in")`，不校验入参；
//! `thread_id` 来自前端 IPC，带 `..`、分隔符或绝对路径时 `join` 会把附件写到
//! `conversations_dir` 之外。所有写 `{thread_id}/in/` 的附件入口在拼路径前先过这里。
//!
//! 规则与插件截图附件（`plugin_workspace_capture_attachment`）一致：非空时必须是
//! `[A-Za-z0-9_-]{1,128}`，且不是 Windows 保留设备名。

use crate::commands::error::{CommandResult, SerializableError};

/// thread_id 最大字节数，与插件截图附件路由同值。
pub(crate) const MAX_ATTACHMENT_THREAD_ID_LEN: usize = 128;

/// 新对话草稿还没有 thread_id，前端以空串调用，附件落在 `conversations/in/`；
/// 放行它以保持现有行为（只放行完全空串，空白串仍拒绝）。Q161⑧ 2026-11-03
pub(crate) const DRAFT_THREAD_ID: &str = "";

/// Windows 保留设备名：作为目录段时会被解释成设备而不是目录。
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn is_allowed_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')
}

/// 校验附件 `thread_id`；不合法返回 `VALIDATION_FAILED`（消息不回显原值）。
pub(crate) fn validate_attachment_thread_id(
    op: &'static str,
    thread_id: &str,
) -> CommandResult<()> {
    if thread_id == DRAFT_THREAD_ID {
        return Ok(());
    }
    let well_formed = thread_id.len() <= MAX_ATTACHMENT_THREAD_ID_LEN
        && thread_id.bytes().all(is_allowed_byte)
        && !WINDOWS_RESERVED_NAMES
            .iter()
            .any(|name| name.eq_ignore_ascii_case(thread_id));
    if well_formed {
        return Ok(());
    }
    Err(SerializableError::validation(format!(
        "{op}.thread_id: thread_id 不合法（仅允许 1-{MAX_ATTACHMENT_THREAD_ID_LEN} 位字母、数字、- 或 _）"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    const OP: &str = "attachment_thread_id_test";

    #[test]
    fn attachment_thread_id_accepts_real_formats_and_draft() {
        let max_len = "a".repeat(MAX_ATTACHMENT_THREAD_ID_LEN);
        for id in [
            "",
            "thread-1730000000000",
            "thread-0123456789abcdef0123456789abcdef",
            "channel-wecom-ab12--1730000000000-0123",
            "subagent-x_1",
            max_len.as_str(),
        ] {
            assert!(validate_attachment_thread_id(OP, id).is_ok(), "{id}");
        }
    }

    #[test]
    fn attachment_thread_id_rejects_traversal_and_malformed() {
        let too_long = "a".repeat(MAX_ATTACHMENT_THREAD_ID_LEN + 1);
        for id in [
            " ",
            ".",
            "..",
            "../x",
            "..\\..\\x",
            "a/b",
            "C:\\Windows",
            "/etc",
            "\\\\server\\share",
            "a.b",
            "con",
            "LPT1",
            "线程",
            too_long.as_str(),
        ] {
            let err = validate_attachment_thread_id(OP, id).expect_err(id);
            assert_eq!(err.code, "VALIDATION_FAILED");
            if id.len() > 2 {
                assert!(!err.message.contains(id), "message must not echo input");
            }
        }
    }
}
