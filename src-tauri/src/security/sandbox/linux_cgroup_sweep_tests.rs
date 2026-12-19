//! 启动时清残留：只清「建它的进程已经不在」的。假机器上手工放几个 slice 目录，`/proc` 也是假的。

use std::ffi::OsString;
use std::fs;
use std::path::Path;

use super::super::test_support::{
    Machine, ACCEPTS_ALL, CONTROLLERS_WITH_CPU, RUNS_VERBATIM, STOP_FAILS,
};
use super::{sweep, SweepInputs, Swept};

/// 假 `/proc` 里唯一在跑的进程，和它的启动时刻。
const LIVE_PID: u32 = 41;
const LIVE_STARTED: u64 = 977;
const LIVE_STAT: &str =
    "41 (stabledge) S 1 41 41 0 -1 4194560 150 0 0 0 1 2 0 0 20 0 1 0 977 1000000 100\n";
/// 另一个正在跑的本应用实例建的。
const OF_A_RUNNING_INSTANCE: &str = "app-stabledge41t977x0.slice";
/// 建它的进程号上现在没有进程。
const OF_A_GONE_PROCESS: &str = "app-stabledge40t500x7.slice";
/// 进程号还在，但已经是另一个进程（启动时刻对不上）。
const OF_A_REUSED_PID: &str = "app-stabledge41t100x2.slice";
/// 别的应用的，名字不是这里起的。
const OF_ANOTHER_APP: &str = "app-org.gnome.Terminal.slice";
const NOT_OURS_EITHER: &str = "app-stabledgehelper.slice";

struct Fixture {
    machine: Machine,
    proc_root: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
        let proc_root = tempfile::tempdir().expect("tempdir");
        let dir = proc_root.path().join(LIVE_PID.to_string());
        fs::create_dir(&dir).expect("create pid dir");
        fs::write(dir.join("stat"), LIVE_STAT).expect("write stat");
        assert!(LIVE_STAT.contains(&format!(" {LIVE_STARTED} ")));
        Self { machine, proc_root }
    }

    fn inputs(&self) -> SweepInputs {
        SweepInputs {
            systemctl: self.machine.systemctl(),
            runtime_dir: Some(self.machine.runtime_dir()),
            cgroup_root: self.machine.cgroup_root(),
            proc_root: self.proc_root.path().to_owned(),
        }
    }
}

#[tokio::test]
async fn only_slices_whose_owner_is_gone_are_released() {
    let fixture = Fixture::new();
    for name in [
        OF_A_RUNNING_INSTANCE,
        OF_A_GONE_PROCESS,
        OF_A_REUSED_PID,
        OF_ANOTHER_APP,
        NOT_OURS_EITHER,
    ] {
        fixture.machine.plant_slice(name);
    }
    let swept = sweep(&fixture.inputs()).await;
    assert_eq!(
        swept,
        Swept {
            released: 2,
            failed: 0,
            kept: 1,
        }
    );
    assert_eq!(
        fixture.machine.slices(),
        [OF_ANOTHER_APP, OF_A_RUNNING_INSTANCE, NOT_OURS_EITHER]
    );
    let mut stopped = fixture.machine.stops();
    stopped.sort();
    assert_eq!(
        stopped,
        [
            format!("--user stop {OF_A_GONE_PROCESS}"),
            format!("--user stop {OF_A_REUSED_PID}"),
        ]
    );
}

#[tokio::test]
async fn slice_that_cannot_be_released_is_counted_and_left_for_next_time() {
    let fixture = Fixture::new();
    fixture.machine.plant_slice(OF_A_GONE_PROCESS);
    fixture.machine.on_stop(STOP_FAILS);
    let swept = sweep(&fixture.inputs()).await;
    assert_eq!(
        swept,
        Swept {
            released: 0,
            failed: 1,
            kept: 0,
        }
    );
    assert_eq!(fixture.machine.slices(), [OF_A_GONE_PROCESS]);
}

#[tokio::test]
async fn nothing_is_done_where_the_user_manager_cannot_be_reached() {
    let fixture = Fixture::new();
    fixture.machine.plant_slice(OF_A_GONE_PROCESS);
    let unreachable = [
        None,
        Some(OsString::from("relative/runtime")),
        Some(OsString::from("/nonexistent/sbx-no-runtime-dir")),
    ];
    for runtime_dir in unreachable {
        let mut inputs = fixture.inputs();
        inputs.runtime_dir = runtime_dir;
        assert_eq!(sweep(&inputs).await, Swept::default());
    }
    // cgroup 树不在该在的位置（不是 cgroup v2，或者没有用户管理器）。
    let mut inputs = fixture.inputs();
    inputs.cgroup_root = Path::new("/nonexistent/sbx-no-cgroup").to_owned();
    assert_eq!(sweep(&inputs).await, Swept::default());
    assert!(fixture.machine.stops().is_empty());
}

#[tokio::test]
async fn machine_with_nothing_left_over_starts_no_process() {
    let fixture = Fixture::new();
    assert_eq!(sweep(&fixture.inputs()).await, Swept::default());
    fixture.machine.plant_slice(OF_A_RUNNING_INSTANCE);
    let swept = sweep(&fixture.inputs()).await;
    assert_eq!(swept.kept, 1);
    assert!(fixture.machine.stops().is_empty());
}
