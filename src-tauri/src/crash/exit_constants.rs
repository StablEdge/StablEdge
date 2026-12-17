//! 退出原因记录（存储域 `machine.logs`）的文件名与上限常量单一定义点。

/// 退出 / 异常事件历史，`<logs>/exit-history.jsonl`，一行一条 [`super::exit_record::ExitRecord`]。
pub const EXIT_HISTORY_FILE: &str = "exit-history.jsonl";
/// 本次会话标记，`<logs>/session.json`；干净退出时删除，下次启动仍在即视为未正常结束。
pub const SESSION_MARKER_FILE: &str = "session.json";
/// 原子改写历史文件时的临时文件后缀。
pub const TMP_SUFFIX: &str = ".tmp";
/// 历史文件只保留最近 N 条（启动时滚动）。
pub const EXIT_HISTORY_MAX_RECORDS: usize = 50;
/// 单次会话内最多落盘的异常事件条数（panic / WebView 重载 / 渲染进程崩溃），防止刷屏。
pub const EXIT_EVENTS_PER_SESSION_MAX: u32 = 20;
/// panic payload 落盘前脱敏后截断到的字符数。
pub const PAYLOAD_MAX_CHARS: usize = 512;
/// panic 位置（`file:line:col`）截断字符数。
pub const LOCATION_MAX_CHARS: usize = 256;
/// 线程名截断字符数。
pub const THREAD_MAX_CHARS: usize = 64;
/// 事件补充说明（如渲染进程失败类型）截断字符数。
pub const DETAIL_MAX_CHARS: usize = 256;
/// 读取历史文件时允许的最大字节数；超出视为损坏只读尾部。
pub const EXIT_HISTORY_READ_MAX_BYTES: u64 = 1024 * 1024;
/// panic 位置缺失时的占位。
pub const UNKNOWN_LOCATION: &str = "<unknown>";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_file_names_lock_values() {
        assert_eq!(EXIT_HISTORY_FILE, "exit-history.jsonl");
        assert_eq!(SESSION_MARKER_FILE, "session.json");
    }
}
