//! 把一次沙箱调用翻成 `stabledge-sandbox run` 的参数（纯函数，不碰系统）。
//!
//! 启动器的命令行是只增不改的契约，选项含义见 `src-tauri/sandbox-launcher/src/args.rs`
//! 和 `run_args.rs`。路径原样传下去：启动器拒绝相对路径和带 `.`、`..` 的写法，也拒绝
//! 可写根和可执行根互相包含，这些都算调用失败，不在这里纠正。
//!
//! # 网络
//!
//! 启动器只有两种取值：`--net deny`（新的网络命名空间，什么都连不上）和 `--net host`（不隔离网络）。
//!
//! | 策略 | 给启动器 |
//! |---|---|
//! | `NetworkPolicy::Deny` | `--net deny` |
//! | `NetworkPolicy::HttpsProxyAllowlist { .. }` | `--net host`，里面的字段都不看 |
//!
//! Skill 脚本每次调用都带第二种（`skill_script/runtime.rs` 的 `attach_network`，三个平台共用，请求里带不带
//! `network_hosts` 都一样），所以 Linux 上脚本每次都有网（用户 11-23 定）。`on_lease_unavailable` 是 Windows
//! 拿不到 WFP lease 时用的，这里不读。
//!
//! 代理照起、代理变量照注入，但在 Linux 上它不是边界：
//! - 认代理环境变量的客户端经代理出去，受代理管（只收 CONNECT、要带本次调用的令牌）；
//! - 自己直接开套接字的不经过代理，代理管不到，这台机器连得到的地方（含本机回环上的端口）它都连得到。
//!
//! 这是不隔离网络的已知后果。要收紧得换做法（独立的网络命名空间加转发），不是在这里加判断。
//!
//! 脚本不能监听：`--net host` 下启动器对 `listen()` 一律回 EPERM，TCP 和 Unix 套接字都是
//! （`sandbox-launcher/src/seccomp_rules_listen.rs`；`--net deny` 下不拒，那时网络命名空间是沙箱自己的）。
//! Skill 脚本每次都是 `--net host`，对它来说就是「不能监听」。这一条经 [`SCRIPTS_CANNOT_LISTEN`] 声明出去，
//! 宿主启动 sidecar 时告诉它（`script_limits.rs`、`sidecar/launch_env.rs`）。

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::{NetworkPolicy, SandboxCommand, SandboxPolicy};

// 选项名和下面几个小函数也给长驻 Worker 的参数（`linux_worker.rs`）用。
pub(super) const SUBCOMMAND_RUN: &str = "run";
pub(super) const OPT_READONLY: &str = "--ro";
pub(super) const OPT_EXECUTABLE: &str = "--rx";
pub(super) const OPT_WRITABLE: &str = "--rw";
/// 遮住一个目录（启动器契约第 2 代起认）。给哪几个见 `linux_mask.rs`。
pub(super) const OPT_MASK: &str = "--mask";
pub(super) const OPT_NET: &str = "--net";
pub(super) const NET_DENY: &str = "deny";
/// 不隔离网络（启动器契约第 2 代起认）。
const NET_HOST: &str = "host";
pub(super) const OPT_RLIMIT_DATA: &str = "--rlimit-data";
const OPT_RLIMIT_CPU: &str = "--rlimit-cpu";
pub(super) const OPT_CWD: &str = "--cwd";
pub(super) const OPT_SHM_DIR: &str = "--shm-dir";
pub(super) const OPT_ENV_PASS: &str = "--env-pass";
pub(super) const PROGRAM_SEPARATOR: &str = "--";

/// 一定给的系统目录：解释器的动态库、系统的 bash 和它调用的工具都在这里。
pub(super) const SYSTEM_USR: &str = "/usr";
/// 存在才给的系统目录。合并了 `/usr` 的系统上它们是指向 `/usr` 下的符号链接，但动态链接器
/// 的路径（`/lib64/ld-linux-x86-64.so.2`）写死在每个可执行文件里，沙箱里必须有这几个名字，
/// 所以按原名给，不解析成真实路径。
pub(super) const SYSTEM_OPTIONAL_EXEC_DIRS: [&str; 3] = ["/bin", "/lib", "/lib64"];
/// 只读给的系统目录：动态链接器缓存、时区、`/etc/alternatives` 里的链接都在这里。
pub(super) const SYSTEM_ETC: &str = "/etc";

/// CPU 时间上限的算法和 macOS 后端一样：超时秒数乘 CPU 百分比，向上取整，至少 1 秒。
const PERCENT_DENOMINATOR: u64 = 100;
const MIN_CPU_SECONDS: u64 = 1;

/// 策略之外、目标程序一定要用到的系统目录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SystemRoots {
    pub executable: Vec<PathBuf>,
    pub readonly: Vec<PathBuf>,
}

impl SystemRoots {
    /// `exists` 由调用方给（正式代码查文件系统），这里不碰系统。
    pub(super) fn detect(exists: impl Fn(&Path) -> bool) -> Self {
        let mut executable = vec![PathBuf::from(SYSTEM_USR)];
        executable.extend(
            SYSTEM_OPTIONAL_EXEC_DIRS
                .iter()
                .map(PathBuf::from)
                .filter(|dir| exists(dir)),
        );
        Self {
            executable,
            readonly: vec![PathBuf::from(SYSTEM_ETC)],
        }
    }
}

/// 这个后端下 Skill 脚本不能监听（见文件头「网络」）。由 `script_limits.rs` 转出去。
pub(super) const SCRIPTS_CANNOT_LISTEN: bool = true;

/// 网络策略对应的 `--net` 取值。带代理的那一种不看里面的字段（见文件头「网络」）。
pub(super) fn net_value(network: &NetworkPolicy) -> &'static str {
    match network {
        NetworkPolicy::Deny => NET_DENY,
        NetworkPolicy::HttpsProxyAllowlist { .. } => NET_HOST,
    }
}

/// CPU 时间上限（秒）。
pub(super) fn cpu_seconds(policy: &SandboxPolicy) -> u64 {
    policy
        .timeout_secs
        .saturating_mul(u64::from(policy.cpu_percent))
        .div_ceil(PERCENT_DENOMINATOR)
        .max(MIN_CPU_SECONDS)
}

pub(super) fn push_paths(args: &mut Vec<OsString>, option: &str, paths: &[PathBuf]) {
    for path in paths {
        push_pair(args, option, path.as_os_str().to_owned());
    }
}

pub(super) fn push_pair(args: &mut Vec<OsString>, option: &str, value: OsString) {
    args.push(OsString::from(option));
    args.push(value);
}

/// 环境变量名，按出现顺序去重。只传名字：值留在启动器进程自己的环境里，由它转给目标
/// 程序，不走命令行（命令行在进程列表里别的用户也看得到）。
pub(super) fn env_names(env: &[(OsString, OsString)]) -> Vec<&OsString> {
    let mut names: Vec<&OsString> = Vec::with_capacity(env.len());
    for (name, _) in env {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// `stabledge-sandbox` 之后的全部参数。顺序固定，改动时同步改 `linux_args_tests.rs`。
///
/// `masks` 是这次调用要遮住的目录（`linux_mask::plan` 算出来的：真实路径、互不包含），可以是空的。
///
/// 内存上限用 `--rlimit-data` 不用 `--rlimit-as`：后者下 Node 一启动就崩（Ubuntu 24.04
/// 实测，记录在 Linux 沙箱方案文档）。
pub(super) fn build_run_args(
    command: &SandboxCommand,
    policy: &SandboxPolicy,
    system: &SystemRoots,
    shm_dir: &Path,
    masks: &[PathBuf],
) -> Vec<OsString> {
    let mut args = vec![OsString::from(SUBCOMMAND_RUN)];
    push_paths(&mut args, OPT_READONLY, &policy.readonly_roots);
    push_paths(&mut args, OPT_READONLY, &system.readonly);
    push_paths(&mut args, OPT_EXECUTABLE, &system.executable);
    push_paths(&mut args, OPT_EXECUTABLE, &policy.executable_roots);
    push_paths(&mut args, OPT_WRITABLE, &policy.writable_roots);
    push_pair(
        &mut args,
        OPT_WRITABLE,
        policy.temp_root.as_os_str().to_owned(),
    );
    push_paths(&mut args, OPT_MASK, masks);
    push_pair(
        &mut args,
        OPT_NET,
        OsString::from(net_value(&policy.network)),
    );
    let memory = u64::try_from(policy.memory_bytes).unwrap_or(u64::MAX);
    push_pair(
        &mut args,
        OPT_RLIMIT_DATA,
        OsString::from(memory.to_string()),
    );
    push_pair(
        &mut args,
        OPT_RLIMIT_CPU,
        OsString::from(cpu_seconds(policy).to_string()),
    );
    push_pair(&mut args, OPT_CWD, command.cwd.as_os_str().to_owned());
    push_pair(&mut args, OPT_SHM_DIR, shm_dir.as_os_str().to_owned());
    for name in env_names(&command.env) {
        push_pair(&mut args, OPT_ENV_PASS, name.clone());
    }
    args.push(OsString::from(PROGRAM_SEPARATOR));
    args.push(command.program.as_os_str().to_owned());
    args.extend(command.args.iter().cloned());
    args
}

#[cfg(test)]
#[path = "linux_args_tests.rs"]
mod tests;
