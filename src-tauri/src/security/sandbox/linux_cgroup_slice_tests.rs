//! 名字怎么起、怎么认回来；收的时候叫 `systemctl` 做什么、各种没收成怎么算。用的是假机器
//! （`linux_cgroup_test_support.rs`），真 `systemctl` 的行为由虚拟机里的端到端用例管。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::super::test_support::{
    Machine, ACCEPTS_ALL, CONTROLLERS_WITH_CPU, RUNS_VERBATIM, STOP_FAILS, STOP_HANGS,
    STOP_LEAVES_IT_THERE,
};
use super::super::Logs;
use super::{
    next_stem, process_started, scope_unit, GroupSlice, Owner, EMPTY_TIMEOUT, PROCS_FILE,
    RELEASE_FAILED, RELEASE_TIMED_OUT, RELEASE_TIMEOUT,
};

const STEM: &str = "stabledge41t977x3";
const SLICE_NAME: &str = "app-stabledge41t977x3.slice";
const REAL_PROC: &str = "/proc";
/// 程序名里带空格和括号的一行 `stat`：启动时刻（第 22 项）是 977。
const STAT_WITH_AWKWARD_NAME: &str =
    "41 (my) app (x)) S 1 41 41 0 -1 4194560 150 0 0 0 1 2 0 0 20 0 1 0 977 1000000 100 18446744073709551615 1 1 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0\n";
/// 比时限宽一点的余量。
const SLACK: Duration = Duration::from_secs(3);

fn machine() -> Machine {
    Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU))
}

/// 这台假机器上一个已经建出来的 slice（目录在）。
fn planted(machine: &Machine) -> (GroupSlice, PathBuf) {
    let slice = GroupSlice::new(&machine.support(true, true, true), STEM);
    let directory = machine.plant_slice(slice.name());
    assert_eq!(slice.directory(), directory);
    (slice, directory)
}

/// 假的 `/proc`：只有 `pid` 这一个进程，启动时刻见 [`STAT_WITH_AWKWARD_NAME`]。
fn proc_with(pid: u32) -> tempfile::TempDir {
    let root = tempfile::tempdir().expect("tempdir");
    let dir = root.path().join(pid.to_string());
    fs::create_dir(&dir).expect("create pid dir");
    fs::write(dir.join("stat"), STAT_WITH_AWKWARD_NAME).expect("write stat");
    root
}

#[test]
fn names_carry_the_owner_and_never_a_dash_after_the_app_prefix() {
    let owner = Owner {
        pid: 41,
        started: 977,
    };
    assert_eq!(owner.stem(3), STEM);
    assert_eq!(scope_unit(STEM), "stabledge41t977x3.scope");
    let slice = GroupSlice::new(&machine().support(true, true, true), STEM);
    assert_eq!(slice.name(), SLICE_NAME);
    assert_eq!(Owner::of_slice(SLICE_NAME), Some(owner));
}

#[test]
fn names_this_code_did_not_give_are_not_recognised() {
    for name in [
        "app.slice",
        "app-other.slice",
        "app-stabledge41.slice",
        "app-stabledge41t977.slice",
        "app-stabledge41t977x.slice",
        "app-stabledge41t977xq.slice",
        "app-stabledgext977x3.slice",
        "app-stabledge41t977x3.scope",
        "stabledge41t977x3.slice",
        "app-stabledge41t977x3-more.slice",
    ] {
        assert_eq!(Owner::of_slice(name), None, "{name}");
    }
}

#[test]
fn each_call_gets_a_name_of_its_own_that_names_this_process() {
    let stems: Vec<String> = (0..50).map(|_| next_stem()).collect();
    assert_eq!(stems.iter().collect::<HashSet<_>>().len(), stems.len());
    for stem in &stems {
        assert!(!stem.contains('-'), "{stem}");
        let owner = Owner::of_slice(&format!("app-{stem}.slice")).expect("recognised");
        assert_eq!(owner.pid, std::process::id());
        assert_ne!(owner.started, 0, "本进程的启动时刻读得到");
        assert!(owner.alive(Path::new(REAL_PROC)));
    }
}

#[test]
fn start_time_is_read_past_a_program_name_with_spaces_and_brackets() {
    let proc_root = proc_with(41);
    assert_eq!(process_started(proc_root.path(), 41), Some(977));
    assert_eq!(process_started(proc_root.path(), 42), None);
}

#[test]
fn owner_is_alive_only_while_the_same_process_holds_the_pid() {
    let proc_root = proc_with(41);
    let alive = |pid, started| Owner { pid, started }.alive(proc_root.path());
    assert!(alive(41, 977));
    // 进程号被别的进程重新用上了。
    assert!(!alive(41, 976));
    // 这个进程号上现在没有进程。
    assert!(!alive(42, 977));
    // 建的时候没读到启动时刻：只凭进程号还在不在。
    assert!(alive(41, 0));
    assert!(!alive(42, 0));
}

#[tokio::test]
async fn release_asks_systemctl_to_stop_the_slice_with_only_the_runtime_dir() {
    let machine = machine();
    let (slice, directory) = planted(&machine);
    assert_eq!(slice.release().await, Ok(()));
    assert!(!directory.exists());
    assert_eq!(machine.stops(), [format!("--user stop {SLICE_NAME}")]);
    let runtime_dir = machine.runtime_dir().into_string().expect("utf-8 path");
    let env = machine.stop_env();
    assert!(env.contains(&format!("XDG_RUNTIME_DIR={runtime_dir}")));
    for name in ["HOME=", "USER=", "CARGO_MANIFEST_DIR="] {
        assert!(!env.iter().any(|line| line.starts_with(name)), "{name}");
    }
}

#[tokio::test]
async fn slice_that_was_never_made_counts_as_released_without_starting_anything() {
    let machine = machine();
    let slice = GroupSlice::new(&machine.support(true, true, true), STEM);
    assert_eq!(slice.release().await, Ok(()));
    assert!(slice.release_logged().await);
    assert!(machine.stops().is_empty());
}

#[tokio::test]
async fn release_that_fails_or_leaves_the_slice_there_is_reported_with_its_code() {
    for behavior in [STOP_FAILS, STOP_LEAVES_IT_THERE] {
        let machine = machine();
        machine.on_stop(behavior);
        let (slice, directory) = planted(&machine);
        assert_eq!(slice.release().await, Err(RELEASE_FAILED), "{behavior}");
        assert!(directory.exists());
    }
}

#[tokio::test]
async fn missing_systemctl_is_a_failed_release() {
    let machine = machine();
    let mut support = machine.support(true, true, true);
    support.systemctl = PathBuf::from("/nonexistent/sbx-no-systemctl");
    let slice = GroupSlice::new(&support, STEM);
    machine.plant_slice(slice.name());
    assert_eq!(slice.release().await, Err(RELEASE_FAILED));
}

#[tokio::test]
async fn release_that_hangs_is_given_up_on_after_the_time_limit() {
    let machine = machine();
    machine.on_stop(STOP_HANGS);
    let (slice, _) = planted(&machine);
    let started = Instant::now();
    assert_eq!(slice.release().await, Err(RELEASE_TIMED_OUT));
    assert!(started.elapsed() >= RELEASE_TIMEOUT);
    assert!(started.elapsed() < RELEASE_TIMEOUT + SLACK);
}

#[tokio::test]
async fn failed_release_is_logged_with_its_code_and_the_slice_name() {
    let machine = machine();
    machine.on_stop(STOP_FAILS);
    let (slice, _) = planted(&machine);
    let logs = Logs::capture();
    assert!(!slice.release_logged().await);
    let text = logs.text();
    assert!(text.contains(RELEASE_FAILED), "{text}");
    assert!(text.contains(SLICE_NAME), "{text}");
}

#[tokio::test]
async fn slice_counts_as_empty_when_no_level_of_it_has_a_process() {
    let machine = machine();
    let (slice, directory) = planted(&machine);
    // 目录在、还没有进程表（假机器上就是这样）。
    assert!(slice.emptied().await);
    let scope = directory.join("stabledge41t977x3.scope");
    fs::create_dir(&scope).expect("create scope dir");
    fs::write(directory.join(PROCS_FILE), "").expect("write procs");
    fs::write(scope.join(PROCS_FILE), "").expect("write procs");
    assert!(slice.emptied().await);
    fs::remove_dir_all(&directory).expect("remove slice dir");
    assert!(slice.emptied().await, "目录没了也算空");
}

#[tokio::test]
async fn slice_with_a_process_left_in_its_scope_is_not_empty_until_it_goes() {
    let machine = machine();
    let (slice, directory) = planted(&machine);
    let scope = directory.join("stabledge41t977x3.scope");
    fs::create_dir(&scope).expect("create scope dir");
    fs::write(scope.join(PROCS_FILE), "4242\n").expect("write procs");
    let started = Instant::now();
    assert!(!slice.emptied().await);
    assert!(started.elapsed() >= EMPTY_TIMEOUT);

    // 等的中途走完了：不用等满。
    let procs = scope.join(PROCS_FILE);
    let leaving = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        fs::write(procs, "").expect("write procs");
    });
    let started = Instant::now();
    assert!(slice.emptied().await);
    assert!(started.elapsed() < EMPTY_TIMEOUT);
    leaving.await.expect("task");
}
