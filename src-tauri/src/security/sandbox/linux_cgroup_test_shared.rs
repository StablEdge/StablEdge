//! 整组资源上限的用例里，假机器的用例（`linux_cgroup_*_tests.rs`）和端到端用例（`linux_cgroup_e2e_tests.rs`、
//! `linux_cgroup_memory_e2e_tests.rs`）都用的两样：收日志的 [`Logs`]，和「真机器的结论、只把 `systemctl` 换成
//! 只会报错的」的 [`FailingRelease`]。假机器本身在 `linux_cgroup_test_support.rs`。

use std::sync::{Arc, Mutex};

use super::test_support::{Machine, ACCEPTS_ALL, RUNS_VERBATIM, STOP_FAILS};
use super::{probe_system, GroupGate};

/// 把本线程上从这时起记的日志收起来，丢弃时停。`#[tokio::test]` 默认是单线程运行时，测试体和它起的
/// 任务都在这条线程上；多线程运行时的用例别用。
pub(in crate::security::sandbox) struct Logs {
    written: LogBuffer,
    _guard: tracing::subscriber::DefaultGuard,
}

#[derive(Clone, Default)]
struct LogBuffer(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for LogBuffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("log buffer").extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Logs {
    pub(in crate::security::sandbox) fn capture() -> Self {
        let written = LogBuffer::default();
        let writer = written.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(move || writer.clone())
            .with_max_level(tracing::Level::TRACE)
            .with_ansi(false)
            .finish();
        Self {
            written,
            _guard: tracing::subscriber::set_default(subscriber),
        }
    }

    pub(in crate::security::sandbox) fn text(&self) -> String {
        String::from_utf8_lossy(&self.written.0.lock().expect("log buffer")).into_owned()
    }
}

/// 端到端用例用：这台真机器探出来的结论，只把收 slice 的 `systemctl` 换成一个只会报错的假的。
pub(in crate::security::sandbox) struct FailingRelease {
    machine: Machine,
    pub groups: GroupGate,
}

impl FailingRelease {
    /// 本机给不出整组上限时是 `None`。
    pub(in crate::security::sandbox) async fn on_this_machine() -> Option<Self> {
        let mut support = probe_system().await.ok()?;
        let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, None);
        machine.on_stop(STOP_FAILS);
        support.systemctl = machine.systemctl();
        let groups = GroupGate::new();
        groups.settle(Ok(support));
        Some(Self { machine, groups })
    }

    /// 假 `systemctl` 被叫去收过的各次参数（`--user stop <slice 名>`）。
    pub(in crate::security::sandbox) fn asked(&self) -> Vec<String> {
        self.machine.stops()
    }
}
