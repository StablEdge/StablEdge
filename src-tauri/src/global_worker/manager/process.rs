use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex};

use tokio::io::BufReader;
use tokio::process::Child;

use crate::plugin::process::{PluginStdin, PluginStdout, SandboxedChild};

/// 保留的 stderr 行数：足够覆盖一段 Node/Python 崩溃栈的关键行。
const STDERR_TAIL_LINES: usize = 8;
/// 每行截断长度，避免 Worker 把整段大对象 dump 进错误信息。
const STDERR_LINE_MAX_CHARS: usize = 240;
/// 拼接尾部行时的分隔符。
const STDERR_TAIL_JOIN: &str = " | ";

/// Worker stderr 的环形尾部缓冲，由后台读线程写、失败路径读。
#[derive(Clone, Default)]
pub(super) struct StderrTail(Arc<Mutex<VecDeque<String>>>);

impl StderrTail {
    pub(super) fn push(&self, line: &str) {
        let Ok(mut lines) = self.0.lock() else {
            return;
        };
        if lines.len() == STDERR_TAIL_LINES {
            lines.pop_front();
        }
        lines.push_back(line.chars().take(STDERR_LINE_MAX_CHARS).collect());
    }

    pub(super) fn snapshot(&self) -> String {
        self.0.lock().map_or_else(
            |_| String::new(),
            |lines| {
                lines
                    .iter()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(STDERR_TAIL_JOIN)
            },
        )
    }
}

pub(super) struct WorkerProcess {
    pub(super) controller: WorkerController,
    pub(super) stdin: PluginStdin,
    pub(super) stdout: BufReader<PluginStdout>,
    pub(super) initialized: bool,
    pub(super) declared_methods: HashSet<String>,
    pub(super) handshake_token: String,
    pub(super) stderr_tail: StderrTail,
    /// 这个进程的退出已计入崩溃预算。重拉失败时死进程留在槽位里，下一次调用凭它
    /// 只重拉、不再重复记账（见 `crash_revive.rs`）；新拉起的进程恒为 `false`。
    pub(super) crash_recorded: bool,
}

pub(super) enum WorkerController {
    Plain(Child),
    Sandbox(SandboxedChild),
}

impl WorkerProcess {
    pub(super) fn has_exited(&mut self) -> Result<bool, String> {
        match &mut self.controller {
            WorkerController::Plain(child) => child
                .try_wait()
                .map(|status| status.is_some())
                .map_err(|error| error.to_string()),
            WorkerController::Sandbox(child) => {
                child.has_exited().map_err(|error| error.to_string())
            }
        }
    }

    pub(super) async fn terminate(&mut self) {
        match &mut self.controller {
            WorkerController::Plain(child) => {
                let _ = crate::process::host_job::kill_adopted(child).await;
            }
            WorkerController::Sandbox(child) => child.terminate().await,
        }
    }
}

/// libtest 的「只列出用例」参数：子进程打印用例名后立即退出。
#[cfg(test)]
const TEST_BINARY_LIST_ARG: &str = "--list";

#[cfg(test)]
impl WorkerProcess {
    /// 测试用进程：子进程是很快自行退出的测试二进制本身（只列用例名，不跑用例），
    /// stdin / stdout 是内存流。槽位、停止、崩溃记账的用例据此造死进程，不用拉起真 Worker。
    pub(super) fn exiting_for_test() -> Self {
        let child = tokio::process::Command::new(std::env::current_exe().expect("test binary"))
            .arg(TEST_BINARY_LIST_ARG)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("exiting child");
        let stdin: PluginStdin = Box::pin(tokio::io::sink());
        let stdout: PluginStdout = Box::pin(tokio::io::empty());
        Self {
            controller: WorkerController::Plain(child),
            stdin,
            stdout: BufReader::new(stdout),
            initialized: false,
            declared_methods: HashSet::new(),
            handshake_token: String::new(),
            stderr_tail: StderrTail::default(),
            crash_recorded: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stderr_tail_keeps_only_recent_truncated_lines() {
        let tail = StderrTail::default();
        for index in 0..(STDERR_TAIL_LINES + 3) {
            tail.push(&format!("line-{index}"));
        }
        let snapshot = tail.snapshot();
        let lines = snapshot.split(STDERR_TAIL_JOIN).collect::<Vec<_>>();
        assert_eq!(lines.len(), STDERR_TAIL_LINES);
        assert_eq!(lines.first(), Some(&"line-3"));
        assert_eq!(lines.last(), Some(&"line-10"));

        let long = StderrTail::default();
        long.push(&"x".repeat(STDERR_LINE_MAX_CHARS * 2));
        assert_eq!(long.snapshot().chars().count(), STDERR_LINE_MAX_CHARS);
    }
}
