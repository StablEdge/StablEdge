use std::ffi::OsString;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::super::test_support::{
    Machine, ACCEPTS_ALL, CONTROLLERS_WITHOUT_CPU, CONTROLLERS_WITH_CPU, REJECTS_LITERAL_FLAG,
    REJECTS_OOM_POLICY, RUNS_VERBATIM, STOP_FAILS, STOP_LEAVES_IT_THERE,
};
use super::super::{
    REASON_ARGS_NOT_VERBATIM, REASON_MEMORY_NOT_DELEGATED, REASON_PROBE_TIMEOUT,
    REASON_SCOPE_REFUSED, REASON_SLICE_UNUSABLE, REASON_SYSTEMD_RUN_MISSING,
    REASON_USER_MANAGER_UNREACHABLE,
};
use super::{probe, ECHO_ARGS};

/// 不管带没带选项，都把参数改了再交给目标（这里直接吐一行别的）。
const RUNS_REWRITTEN: &str = "echo rewritten; exit 0";
/// 只有带了 `--expand-environment=no` 才原样（systemd 259 的样子）。
const RUNS_VERBATIM_ONLY_WITH_LITERAL_FLAG: &str =
    "[ $literal = yes ] && exec \"$@\"; echo rewritten; exit 0";
/// `exec`：让被结束的就是 sleep 本身，不留下它继续睡。
const RUNS_FOREVER: &str = "exec sleep 30";
/// 程序照常跑，但那层 slice 不在按名字推出来的位置上。
const RUNS_WITH_THE_SLICE_ELSEWHERE: &str = "rm -rf \"$slice_dir\"; exec \"$@\"";
/// slice 在该在的位置，但里面没有计数文件；有，但少了要看的计数。
const RUNS_WITHOUT_THE_COUNTER: &str = "rm -f \"$slice_dir/memory.events\"; exec \"$@\"";
const RUNS_WITH_A_COUNTER_MISSING_A_KEY: &str =
    "printf 'low 0\\nhigh 0\\nmax 0\\noom_kill 0\\n' > \"$slice_dir/memory.events\"; exec \"$@\"";
/// 第 5、6 个参数（从 0 数是 4、5）是这次试的那个 scope 和它那层 slice 的名字，每次不一样。
const UNIT_ARG_AT: usize = 4;
const SHORT_TRIAL_TIMEOUT: Duration = Duration::from_millis(300);
/// 超时用例的上限：远小于假程序睡的时间，说明没有等它自己结束，也没有接着试另外三种。
const TEST_DEADLINE: Duration = Duration::from_secs(20);
const ALL_TRIALS: usize = 4;
/// 四种试法里不带 `--expand-environment=no` 的那两种。
const TRIALS_WITHOUT_LITERAL_FLAG: usize = 2;

/// 两个选项都带时，假 `systemd-run` 该收到的全部参数，照它记下来的样子（一行一个）；不含每次不一样的那两个
/// 名字参数（见 [`take_names`]）。
fn args_with_both_options() -> Vec<String> {
    let mut args: Vec<String> = [
        "--user",
        "--scope",
        "--quiet",
        "--collect",
        "--expand-environment=no",
        "-p",
        "MemoryMax=67108864",
        "-p",
        "MemorySwapMax=0",
        "-p",
        "OOMPolicy=kill",
        "-p",
        "CPUQuota=100%",
        "--",
        "/usr/bin/printf",
        // `printf` 的格式串是 `%s` 加一个真换行，记下来占两行：`%s` 和一个空行。
        "%s",
        "",
    ]
    .iter()
    .map(|&arg| arg.to_owned())
    .collect();
    args.extend(ECHO_ARGS.iter().map(|&arg| arg.to_owned()));
    args
}

/// 把 `--unit=`、`--slice=` 两个参数从记下来的参数里取出来，返回 slice 的名字。两个名字要是同一段、本进程起的。
fn take_names(args: &mut Vec<String>) -> String {
    let unit = args.remove(UNIT_ARG_AT);
    let slice = args.remove(UNIT_ARG_AT);
    let stem = unit
        .strip_prefix("--unit=")
        .and_then(|name| name.strip_suffix(".scope"))
        .expect("unit name");
    assert!(
        stem.starts_with(&format!("stabledge{}t", std::process::id())),
        "{stem}"
    );
    assert!(!stem.contains('-'), "{stem}");
    assert_eq!(slice, format!("--slice=app-{stem}.slice"));
    format!("app-{stem}.slice")
}

#[tokio::test]
async fn systemd_knowing_both_options_is_usable_on_the_first_try() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Ok(machine.support(true, true, true)));
    assert_eq!(machine.calls(), 1);
    let mut args = machine.last_args();
    let slice = take_names(&mut args);
    assert_eq!(args, args_with_both_options());
    // 试完把试的那层 slice 收掉：只带运行时目录这一个变量。
    assert_eq!(machine.stops(), [format!("--user stop {slice}")]);
    assert!(machine.slices().is_empty());
    let runtime_dir = machine.runtime_dir().into_string().expect("utf-8 path");
    let env = machine.stop_env();
    assert!(env.contains(&format!("XDG_RUNTIME_DIR={runtime_dir}")));
    assert!(!env.iter().any(|line| line.starts_with("HOME=")));
}

#[tokio::test]
async fn slice_that_cannot_be_released_means_no_group_limits() {
    for behavior in [STOP_FAILS, STOP_LEAVES_IT_THERE] {
        let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
        machine.on_stop(behavior);
        let verdict = probe(&machine.inputs()).await;
        assert_eq!(verdict, Err(REASON_SLICE_UNUSABLE), "{behavior}");
        // 不接着试另外三种带法。
        assert_eq!(machine.calls(), 1);
    }
}

#[tokio::test]
async fn missing_systemctl_means_no_group_limits() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let mut inputs = machine.inputs();
    inputs.systemctl = PathBuf::from("/nonexistent/sbx-no-systemctl");
    assert_eq!(probe(&inputs).await, Err(REASON_SLICE_UNUSABLE));
}

#[tokio::test]
async fn slice_that_is_not_where_its_name_says_means_no_group_limits() {
    let machine = Machine::new(
        ACCEPTS_ALL,
        RUNS_WITH_THE_SLICE_ELSEWHERE,
        Some(CONTROLLERS_WITH_CPU),
    );
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Err(REASON_SLICE_UNUSABLE));
    assert_eq!(machine.calls(), 1);
}

/// 正式调用靠这份计数认超没超限：探测时就读不出的机器算给不出，试的那层 slice 照样收掉。
#[tokio::test]
async fn slice_whose_counter_cannot_be_read_means_no_group_limits() {
    for run in [RUNS_WITHOUT_THE_COUNTER, RUNS_WITH_A_COUNTER_MISSING_A_KEY] {
        let machine = Machine::new(ACCEPTS_ALL, run, Some(CONTROLLERS_WITH_CPU));
        let verdict = probe(&machine.inputs()).await;
        assert_eq!(verdict, Err(REASON_SLICE_UNUSABLE), "{run}");
        assert_eq!(machine.calls(), 1, "{run}");
        assert!(machine.slices().is_empty(), "{run}");
    }
}

#[tokio::test]
async fn trial_scope_sees_only_the_runtime_dir_from_the_host_environment() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    probe(&machine.inputs()).await.expect("usable");
    let runtime_dir = machine.runtime_dir().into_string().expect("utf-8 path");
    let env = machine.last_env();
    assert!(env.contains(&format!("XDG_RUNTIME_DIR={runtime_dir}")));
    // 宿主的环境一个都不带过去（测试进程里这几个都有值）。
    for name in ["HOME=", "USER=", "CARGO_MANIFEST_DIR="] {
        assert!(!env.iter().any(|line| line.starts_with(name)), "{name}");
    }
}

#[tokio::test]
async fn systemd_knowing_neither_option_is_usable_without_them() {
    let check = format!("{REJECTS_LITERAL_FLAG}\n{REJECTS_OOM_POLICY}");
    let machine = Machine::new(&check, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Ok(machine.support(true, false, false)));
    assert_eq!(machine.calls(), ALL_TRIALS);
    let args = machine.last_args();
    assert!(!args.iter().any(|arg| arg == "--expand-environment=no"));
    assert!(!args.iter().any(|arg| arg.starts_with("OOMPolicy=")));
}

#[tokio::test]
async fn systemd_knowing_only_the_literal_flag_keeps_it() {
    let machine = Machine::new(
        REJECTS_OOM_POLICY,
        RUNS_VERBATIM_ONLY_WITH_LITERAL_FLAG,
        Some(CONTROLLERS_WITH_CPU),
    );
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Ok(machine.support(true, false, true)));
    assert_eq!(machine.calls(), 2);
}

#[tokio::test]
async fn cpu_not_delegated_is_usable_without_a_cpu_quota() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITHOUT_CPU));
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Ok(machine.support(false, true, true)));
    assert!(!machine
        .last_args()
        .iter()
        .any(|arg| arg.starts_with("CPUQuota=")));
}

#[tokio::test]
async fn rewritten_arguments_that_cannot_be_turned_off_are_not_usable() {
    let machine = Machine::new(
        REJECTS_LITERAL_FLAG,
        RUNS_REWRITTEN,
        Some(CONTROLLERS_WITH_CPU),
    );
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Err(REASON_ARGS_NOT_VERBATIM));
    assert_eq!(machine.calls(), ALL_TRIALS);
    // 带那个选项的两次还没建 slice 就被拒了，没有东西要收；另外两次起来了、参数变了样，各建了一层 slice，都收掉。
    assert_eq!(machine.stops().len(), TRIALS_WITHOUT_LITERAL_FLAG);
    assert!(machine.slices().is_empty());
}

#[tokio::test]
async fn scope_that_never_starts_is_refused() {
    let machine = Machine::new("exit 1", RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Err(REASON_SCOPE_REFUSED));
    assert_eq!(machine.calls(), ALL_TRIALS);
    // 没起来就没有 slice，不去起 `systemctl`。
    assert!(machine.stops().is_empty());
}

#[tokio::test]
async fn missing_echo_program_is_refused() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let mut inputs = machine.inputs();
    inputs.echo_program = PathBuf::from("/nonexistent/sbx-no-printf");
    assert_eq!(probe(&inputs).await, Err(REASON_SCOPE_REFUSED));
}

#[tokio::test]
async fn hanging_scope_times_out_without_trying_the_other_ways() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_FOREVER, Some(CONTROLLERS_WITH_CPU));
    let mut inputs = machine.inputs();
    inputs.trial_timeout = SHORT_TRIAL_TIMEOUT;
    let started = Instant::now();
    assert_eq!(probe(&inputs).await, Err(REASON_PROBE_TIMEOUT));
    assert!(started.elapsed() < TEST_DEADLINE);
    assert_eq!(machine.calls(), 1);
}

#[tokio::test]
async fn missing_systemd_run_is_reported_first() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let mut inputs = machine.inputs();
    inputs.systemd_run = PathBuf::from("/nonexistent/sbx-no-systemd-run");
    assert_eq!(probe(&inputs).await, Err(REASON_SYSTEMD_RUN_MISSING));
}

#[tokio::test]
async fn runtime_dir_must_be_absolute_and_hold_a_manager_socket() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(CONTROLLERS_WITH_CPU));
    let empty = tempfile::tempdir().expect("tempdir");
    let unreachable = [
        None,
        Some(OsString::new()),
        Some(OsString::from("relative/runtime")),
        Some(OsString::from("/nonexistent/sbx-no-runtime-dir")),
        // 目录在，但里面没有用户管理器的套接字。
        Some(empty.path().as_os_str().to_owned()),
    ];
    for runtime_dir in unreachable {
        let mut inputs = machine.inputs();
        inputs.runtime_dir = runtime_dir.clone();
        let verdict = probe(&inputs).await;
        assert_eq!(
            verdict,
            Err(REASON_USER_MANAGER_UNREACHABLE),
            "{runtime_dir:?}"
        );
    }
    assert_eq!(machine.calls(), 0);
}

#[tokio::test]
async fn missing_controllers_file_means_no_user_manager() {
    let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, None);
    let verdict = probe(&machine.inputs()).await;
    assert_eq!(verdict, Err(REASON_USER_MANAGER_UNREACHABLE));
    assert_eq!(machine.calls(), 0);
}

#[tokio::test]
async fn memory_not_delegated_is_reported_without_starting_a_scope() {
    for controllers in ["cpu pids\n", "\n", "memory.extra cpu\n"] {
        let machine = Machine::new(ACCEPTS_ALL, RUNS_VERBATIM, Some(controllers));
        let verdict = probe(&machine.inputs()).await;
        assert_eq!(verdict, Err(REASON_MEMORY_NOT_DELEGATED), "{controllers:?}");
        assert_eq!(machine.calls(), 0);
    }
}
