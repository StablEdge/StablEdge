//! Linux 上的启动失败诊断：不拍进程现场，也不写诊断行。对外接口和 `diagnosis.rs`（Windows）相同，
//! 让 [`super::launch_plan`] 和 `process.rs` 不用分平台写。
//!
//! Windows 那份要查的是 Edge 旧壳把启动交给了谁、当时 EdgeUpdate 在不在跑，靠的是 ToolHelp
//! 进程快照和 Edge 安装目录；Linux 上驱动的是 Google Chrome，没有这件事。启动失败时该记的
//! （退出码、参数、浏览器自己的输出）`process.rs` 已经记在 `Edge closed the CDP pipe` 那一行里。

use super::launch_plan::LaunchFailure;
use super::pending_update::UpdateEvidence;
use std::path::Path;

/// 移交类失败那一刻的进程现场。Linux 上 [`capture`] 不拍，这个类型只为让
/// [`LaunchFailure`] 的字段两边一致。
// 生产里造不出值、也没人读字段，只有单测会构造它。
#[allow(dead_code)]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProcessSnapshot {
    /// 首次启动的进程树兜底句柄里还活着的进程数。Linux 上没有这样的句柄，总是 `None`。
    pub job_active_processes: Option<u32>,
}

/// 不拍现场，总是 `None`。签名与 Windows 版相同（那边在阻塞线程里限时拍快照）。
pub async fn capture(
    _root_pid: u32,
    _job_active_processes: Option<u32>,
) -> Option<ProcessSnapshot> {
    None
}

/// 不写诊断行：Linux 上没有 Windows 那份要记的更新挂起证据和进程现场。
pub fn log_launch_failure(_exe: &Path, _failure: &LaunchFailure, _evidence: &UpdateEvidence) {}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT_PID: u32 = 1;
    const JOB_ACTIVE: u32 = 2;

    #[tokio::test]
    async fn nothing_is_captured_on_linux() {
        assert_eq!(capture(ROOT_PID, Some(JOB_ACTIVE)).await, None);
    }
}
