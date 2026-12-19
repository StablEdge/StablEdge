use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::super::{LeaseUnavailable, NetworkPolicy, RuntimeKind, SandboxCommand, SandboxPolicy};
use super::{build_run_args, cpu_seconds, SystemRoots, OPT_MASK, OPT_NET};

const MEMORY_BYTES: usize = 536_870_912;
const TIMEOUT_SECS: u64 = 30;
const CPU_PERCENT: u32 = 50;
const SECRET_VALUE: &str = "secret-value-must-not-reach-argv";

fn policy() -> SandboxPolicy {
    SandboxPolicy {
        readonly_roots: vec![PathBuf::from("/skills/demo"), PathBuf::from("/opt/app/rt")],
        executable_roots: vec![PathBuf::from("/opt/app/rt/python")],
        writable_roots: vec![PathBuf::from("/home/u/work")],
        temp_root: PathBuf::from("/var/cache/app/call-1"),
        network: NetworkPolicy::Deny,
        runtime: RuntimeKind::Python,
        timeout_secs: TIMEOUT_SECS,
        max_output_bytes: 1024,
        memory_bytes: MEMORY_BYTES,
        cpu_percent: CPU_PERCENT,
    }
}

fn command() -> SandboxCommand {
    SandboxCommand {
        program: PathBuf::from("/opt/app/rt/python/bin/python3"),
        args: vec!["-I".into(), "/skills/demo/run.py".into(), "--flag".into()],
        cwd: PathBuf::from("/home/u/work"),
        env: vec![
            ("HOME".into(), "/var/cache/app/call-1".into()),
            ("API_TOKEN".into(), SECRET_VALUE.into()),
            ("HOME".into(), "/elsewhere".into()),
        ],
    }
}

fn system() -> SystemRoots {
    SystemRoots {
        executable: vec![PathBuf::from("/usr"), PathBuf::from("/lib64")],
        readonly: vec![PathBuf::from("/etc")],
    }
}

const SHM_DIR: &str = "/t/.dev-shm";

/// 不带遮住名单的参数。
fn unmasked_args(command: &SandboxCommand) -> Vec<OsString> {
    build_run_args(command, &policy(), &system(), Path::new(SHM_DIR), &[])
}

fn as_strings(args: &[OsString]) -> Vec<String> {
    args.iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn run_args_follow_the_launcher_contract() {
    let args = build_run_args(
        &command(),
        &policy(),
        &system(),
        Path::new("/var/cache/app/call-1/.dev-shm"),
        &[PathBuf::from("/home/u/work/.config/app")],
    );
    let expected = [
        "run",
        "--ro",
        "/skills/demo",
        "--ro",
        "/opt/app/rt",
        "--ro",
        "/etc",
        "--rx",
        "/usr",
        "--rx",
        "/lib64",
        "--rx",
        "/opt/app/rt/python",
        "--rw",
        "/home/u/work",
        "--rw",
        "/var/cache/app/call-1",
        "--mask",
        "/home/u/work/.config/app",
        "--net",
        "deny",
        "--rlimit-data",
        "536870912",
        "--rlimit-cpu",
        "15",
        "--cwd",
        "/home/u/work",
        "--shm-dir",
        "/var/cache/app/call-1/.dev-shm",
        "--env-pass",
        "HOME",
        "--env-pass",
        "API_TOKEN",
        "--",
        "/opt/app/rt/python/bin/python3",
        "-I",
        "/skills/demo/run.py",
        "--flag",
    ];
    assert_eq!(as_strings(&args), expected);
}

#[test]
fn env_values_never_reach_the_command_line() {
    let args = unmasked_args(&command());
    assert!(as_strings(&args)
        .iter()
        .all(|arg| !arg.contains(SECRET_VALUE)));
}

#[test]
fn each_env_name_is_passed_once() {
    let args = as_strings(&unmasked_args(&command()));
    let home_count = args
        .windows(2)
        .filter(|pair| pair[0] == "--env-pass" && pair[1] == "HOME")
        .count();
    assert_eq!(home_count, 1);
}

#[test]
fn program_arguments_stay_after_the_separator() {
    let mut command = command();
    command.args = vec!["--net".into(), "allow".into()];
    let args = as_strings(&unmasked_args(&command));
    let separator = args
        .iter()
        .position(|arg| arg == "--")
        .expect("separator present");
    let allow_at = args
        .iter()
        .position(|arg| arg == "allow")
        .expect("program argument present");
    assert!(allow_at > separator);
    let host_options = &args[..separator];
    let net_options = host_options.iter().filter(|arg| *arg == "--net").count();
    assert_eq!(net_options, 1, "分隔符之前只有宿主给的那一个");
}

#[test]
fn masks_are_passed_one_option_each_and_none_when_empty() {
    let masks = [PathBuf::from("/a/one"), PathBuf::from("/b/two")];
    let shm_dir = Path::new(SHM_DIR);
    let args = build_run_args(&command(), &policy(), &system(), shm_dir, &masks);
    let args = as_strings(&args);
    let masked: Vec<&str> = args
        .windows(2)
        .filter(|pair| pair[0] == OPT_MASK)
        .map(|pair| pair[1].as_str())
        .collect();
    assert_eq!(masked, ["/a/one", "/b/two"]);

    let args = as_strings(&unmasked_args(&command()));
    assert!(args.iter().all(|arg| arg != OPT_MASK));
}

/// 宿主给启动器的 `--net` 取值（分隔符之前的）。
fn net_values(policy: &SandboxPolicy) -> Vec<String> {
    let args = build_run_args(&command(), policy, &system(), Path::new(SHM_DIR), &[]);
    let args = as_strings(&args);
    let separator = args.iter().position(|arg| arg == "--").expect("分隔符");
    args[..separator]
        .windows(2)
        .filter(|pair| pair[0] == OPT_NET)
        .map(|pair| pair[1].clone())
        .collect()
}

#[test]
fn deny_policy_keeps_the_network_closed() {
    assert_eq!(net_values(&policy()), ["deny"]);
}

/// 带代理的策略一律不隔离网络，只给一个 `--net`；`on_lease_unavailable` 取哪个都一样（Linux 不读它）。
#[test]
fn proxy_policy_gets_the_host_network_whatever_the_lease_setting() {
    for on_lease_unavailable in [LeaseUnavailable::Fail, LeaseUnavailable::RunOffline] {
        let mut policy = policy();
        policy.network = NetworkPolicy::HttpsProxyAllowlist {
            proxy_port: 8080,
            proxy_token: "token".to_owned(),
            on_lease_unavailable,
        };
        assert_eq!(net_values(&policy), ["host"]);
    }
}

#[test]
fn cpu_seconds_scale_with_timeout_and_percent() {
    let mut policy = policy();
    assert_eq!(cpu_seconds(&policy), 15);
    policy.timeout_secs = 3;
    assert_eq!(cpu_seconds(&policy), 2, "1.5 秒向上取整");
    policy.timeout_secs = 1;
    policy.cpu_percent = 1;
    assert_eq!(cpu_seconds(&policy), 1, "至少 1 秒");
}

#[test]
fn system_roots_include_only_existing_optional_dirs() {
    let roots = SystemRoots::detect(|path| path == Path::new("/lib64"));
    assert_eq!(
        roots.executable,
        [PathBuf::from("/usr"), PathBuf::from("/lib64")]
    );
    assert_eq!(roots.readonly, [PathBuf::from("/etc")]);
}

#[test]
fn system_usr_is_given_even_when_nothing_optional_exists() {
    let roots = SystemRoots::detect(|_| false);
    assert_eq!(roots.executable, [PathBuf::from("/usr")]);
}
