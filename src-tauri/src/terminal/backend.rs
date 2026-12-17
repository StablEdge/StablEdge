//! 终端后端 trait：manager 对「本地 PTY / SSH channel」的统一控制面。
//!
//! 输出与终态**不**经本 trait 回流——后端各自的读取 / 泵任务直接写
//! [`super::session::SessionShared`]（环形缓冲 + 状态机 + 日志），manager 的
//! read / wait / list 只消费 `SessionShared`。本 trait 只覆盖三个入向控制点，
//! 全部同步（SSH 侧经无界队列转交泵任务，保持调用方无 async 依赖）。

use crate::security::error::SecurityError;

pub(super) trait TerminalBackend: Send + Sync {
    /// 向后端写入用户输入（本地 PTY stdin / SSH channel data）。
    fn write(&self, bytes: &[u8]) -> Result<(), SecurityError>;

    /// 同步终端可视尺寸（本地 PTY resize / SSH window-change）。best-effort。
    fn resize(&self, rows: u16, cols: u16);

    /// 请求结束后端进程 / 通道。best-effort；终态由各自监控任务写回
    /// `SessionShared`，日志文件不随 kill 删除。
    fn kill(&self);
}
