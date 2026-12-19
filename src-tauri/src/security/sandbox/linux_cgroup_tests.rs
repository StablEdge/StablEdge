//! 套在启动器前面的那串参数怎么拼、环境怎么带。探测结论怎么记在 `linux_cgroup_gate_tests.rs`。

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::test_support::{Machine, ACCEPTS_ALL, CONTROLLERS_WITH_CPU, RUNS_VERBATIM};
use super::{launcher_command, GroupLimits, GroupSupport, Scope};

const MEMORY_BYTES: u64 = 256 * 1024 * 1024;
const CPU_PERCENT: u32 = 25;
const CORES: u32 = 8;
const BOTH: GroupLimits = GroupLimits {
    memory_bytes: Some(MEMORY_BYTES),
    cpu_percent: Some(CPU_PERCENT),
};
const CPU_ONLY: GroupLimits = GroupLimits {
    memory_bytes: None,
    cpu_percent: Some(CPU_PERCENT),
};
const NOTHING: GroupLimits = GroupLimits {
    memory_bytes: None,
    cpu_percent: None,
};
const ENV_PROGRAM: &str = "/usr/bin/env";
/// 这次调用的名字：scope 和它那层 slice 都从它来。
const STEM: &str = "stabledge7t9x0";
const ARG_UNIT: &str = "--unit=stabledge7t9x0.scope";
const ARG_SLICE: &str = "--slice=app-stabledge7t9x0.slice";

fn support(cpu: bool, oom_kill: bool, literal_flag: bool) -> GroupSupport {
    GroupSupport {
        systemd_run: PathBuf::from("/fake/systemd-run"),
        systemctl: PathBuf::from("/fake/systemctl"),
        manager_cgroup: PathBuf::from("/fake/cgroup/manager"),
        runtime_dir: OsString::from("/fake/runtime"),
        cpu,
        oom_kill,
        literal_flag,
    }
}

/// 套在启动器前面的参数（不含 `systemd-run` 自己）。
fn leading(support: &GroupSupport, limits: GroupLimits) -> Option<Vec<String>> {
    let scope = Scope::plan(support, limits, CORES, &[], STEM)?;
    Some(
        scope
            .leading
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect(),
    )
}

fn env_pair(name: &str) -> (OsString, OsString) {
    (OsString::from(name), OsString::from("caller-value"))
}

#[test]
fn memory_and_cpu_become_scope_properties_in_a_fixed_order() {
    let args = leading(&support(true, true, true), BOTH).expect("scope");
    assert_eq!(
        args,
        [
            "--user",
            "--scope",
            "--quiet",
            "--collect",
            ARG_UNIT,
            ARG_SLICE,
            "--expand-environment=no",
            "-p",
            "MemoryMax=268435456",
            "-p",
            "MemorySwapMax=0",
            "-p",
            "OOMPolicy=kill",
            "-p",
            // 25% 是占整台机器的份额：8 个核上是两个核。
            "CPUQuota=200%",
            "--",
        ]
    );
}

#[test]
fn options_the_system_does_not_know_are_left_out() {
    let args = leading(&support(true, false, false), BOTH).expect("scope");
    assert_eq!(
        args,
        [
            "--user",
            "--scope",
            "--quiet",
            "--collect",
            ARG_UNIT,
            ARG_SLICE,
            "-p",
            "MemoryMax=268435456",
            "-p",
            "MemorySwapMax=0",
            "-p",
            "CPUQuota=200%",
            "--",
        ]
    );
}

#[test]
fn scope_sits_in_a_slice_of_its_own_under_the_app_slice() {
    let scope = Scope::plan(&support(true, true, true), BOTH, CORES, &[], STEM).expect("scope");
    assert_eq!(scope.slice().name(), "app-stabledge7t9x0.slice");
    assert_eq!(
        scope.slice().directory(),
        Path::new("/fake/cgroup/manager/app.slice/app-stabledge7t9x0.slice")
    );
}

#[test]
fn memory_limit_always_turns_swap_off() {
    let args = leading(&support(false, false, true), BOTH).expect("scope");
    assert!(args.iter().any(|arg| arg == "MemorySwapMax=0"));
    assert!(!args.iter().any(|arg| arg.starts_with("CPUQuota=")));
}

#[test]
fn cpu_alone_carries_no_memory_properties() {
    let args = leading(&support(true, true, true), CPU_ONLY).expect("scope");
    assert_eq!(
        args,
        [
            "--user",
            "--scope",
            "--quiet",
            "--collect",
            ARG_UNIT,
            ARG_SLICE,
            "--expand-environment=no",
            "-p",
            "CPUQuota=200%",
            "--",
        ]
    );
}

#[test]
fn nothing_to_set_means_no_scope() {
    assert_eq!(leading(&support(true, true, true), NOTHING), None);
    // 只要 CPU，而本机 cpu 控制器没交给用户。
    assert_eq!(leading(&support(false, true, true), CPU_ONLY), None);
}

#[test]
fn zero_cores_counts_as_one() {
    let scope = Scope::plan(&support(true, true, true), CPU_ONLY, 0, &[], STEM).expect("scope");
    assert!(scope.leading.contains(&OsString::from("CPUQuota=25%")));
}

#[test]
fn cpu_share_above_the_whole_machine_is_capped() {
    let over = GroupLimits {
        memory_bytes: None,
        cpu_percent: Some(250),
    };
    let args = leading(&support(true, true, true), over).expect("scope");
    // 100% × 8 个核。
    assert!(args.iter().any(|arg| arg == "CPUQuota=800%"));
}

#[test]
fn caller_variable_with_a_reserved_name_means_no_scope() {
    for name in ["XDG_RUNTIME_DIR", "INVOCATION_ID"] {
        let env = [env_pair("SBX_TEST_VISIBLE"), env_pair(name)];
        let scope = Scope::plan(&support(true, true, true), BOTH, CORES, &env, STEM);
        assert_eq!(scope, None, "{name}");
    }
    let env = [env_pair("SBX_TEST_VISIBLE"), env_pair("XDG_RUNTIME_DIR_2")];
    assert!(Scope::plan(&support(true, true, true), BOTH, CORES, &env, STEM).is_some());
}

/// 经假 `systemd-run` 跑 `env`，返回它打印的各行。
async fn env_seen_through(scope: Option<&Scope>) -> Vec<String> {
    let env = vec![env_pair("SBX_TEST_VISIBLE")];
    let output = launcher_command(scope, Path::new(ENV_PROGRAM), Vec::new(), env)
        .output()
        .await
        .expect("run env");
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .expect("utf-8")
        .lines()
        .map(str::to_owned)
        .collect()
}

#[tokio::test]
async fn scoped_command_puts_systemd_run_in_front_and_adds_the_runtime_dir() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let support = machine.support(true, true, true);
    let scope = Scope::plan(&support, BOTH, CORES, &[], STEM).expect("scope");
    let seen = env_seen_through(Some(&scope)).await;
    assert_eq!(machine.calls(), 1);
    assert_eq!(
        machine.last_args().last().map(String::as_str),
        Some(ENV_PROGRAM)
    );
    let runtime_dir = machine.runtime_dir().into_string().expect("utf-8 path");
    assert!(seen.contains(&"SBX_TEST_VISIBLE=caller-value".to_owned()));
    assert!(seen.contains(&format!("XDG_RUNTIME_DIR={runtime_dir}")));
    // 宿主的环境照样一个都不带。
    assert!(!seen
        .iter()
        .any(|line| line.starts_with("CARGO_MANIFEST_DIR=")));
}

#[tokio::test]
async fn unscoped_command_is_the_launcher_itself_with_only_the_callers_environment() {
    let seen = env_seen_through(None).await;
    assert_eq!(seen, ["SBX_TEST_VISIBLE=caller-value"]);
}
