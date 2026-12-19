//! 探这台机器给不给得出整组资源上限（`linux_cgroup.rs`）。按探到的能力判断，不看发行版名字、不看
//! systemd 版本号。五步，前一步不过就不往下走：
//!
//! 1. `systemd-run` 在不在。
//! 2. 宿主的 `XDG_RUNTIME_DIR` 下有没有用户管理器的套接字。
//! 3. 读用户管理器那一层的 `cgroup.controllers`：没有 `memory` 算给不出；没有 `cpu` 只是不给 CPU 上限。
//!    不能靠 `systemd-run` 报不报错：cpu 没交给用户时它照样返回 0、一句不说（Ubuntu 22.04 实测）。
//!    要读用户管理器这一层，不是 `app.slice`：后者平时不往下交 cpu，带 `CPUQuota` 的 scope 起来时才打开。
//! 4. 真起一个带上限的 scope，让里面的程序把一串带特殊字符的参数吐回来，逐字节相同才算可用。
//!    `--expand-environment=no` 和 `OOMPolicy` 各版本认不认不一样，不认的版本带了整个调用起不来，
//!    所以按「两个都带、只带前一个、只带后一个、都不带」依次试，取第一个参数原样到达的。
//! 5. 试的那个 scope 和正式调用一样放在自己的一层 slice 里（`linux_cgroup_slice.rs`）。程序退出以后这层 slice
//!    要在按名字推出来的那个目录上、里面的 `memory.events` 读得懂（两个计数都在），并且 `systemctl --user stop`
//!    收得掉（返回 0、目录没了）。哪一样不成都算给不出：整组内存超没超限只读这层 slice 的计数文件，不换别的
//!    读法凑合。
//!
//! 第 4、5 步用的命令和正式调用是同一个函数拼的（`launcher_command`），只是把启动器换成吐参数的程序。
//! 没试成的那几次也可能已经把 slice 建出来了，每次试完都收一遍。

use std::ffi::{OsStr, OsString};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use super::oom::over_limit_now;
use super::slice::{next_stem, SYSTEMCTL_PATH};
use super::{
    launcher_command, GroupLimits, GroupSupport, Scope, Verdict, ENV_RUNTIME_DIR,
    REASON_ARGS_NOT_VERBATIM, REASON_MEMORY_NOT_DELEGATED, REASON_PROBE_TIMEOUT,
    REASON_SCOPE_REFUSED, REASON_SLICE_UNUSABLE, REASON_SYSTEMD_RUN_MISSING,
    REASON_USER_MANAGER_UNREACHABLE, SYSTEMD_RUN_PATH,
};

const CGROUP_ROOT: &str = "/sys/fs/cgroup";
const CONTROLLERS_FILE: &str = "cgroup.controllers";
const CONTROLLER_MEMORY: &str = "memory";
const CONTROLLER_CPU: &str = "cpu";
/// 用户管理器在运行时目录下的套接字：它自己的，和会话总线的。有一个就去试。
const MANAGER_SOCKETS: [&str; 2] = ["systemd/private", "bus"];
/// 吐参数的程序：`printf '%s\n' 参数…` 把每个参数原样写一行。
const ECHO_PROGRAM: &str = "/usr/bin/printf";
const ECHO_FORMAT: &str = "%s\n";
const ECHO_LINE_END: &str = "\n";
/// 要原样到达的参数：`$`、`%`、反斜杠、单引号、双引号、空格、非 ASCII 字符。前四个是 systemd 259
/// 默认会改写的写法（`$$` 变 `$`、变量被展开、不存在的变量变空串）。
pub(super) const ECHO_ARGS: [&str; 10] = [
    "a$$b",
    "${HOME}",
    "$HOME",
    "${SBX_NO_SUCH_VARIABLE}",
    "%h%%",
    "back\\slash\\n",
    "it's",
    "say \"x\"",
    "two words",
    "中",
];
/// 试的那个 scope 带的上限：够 `printf` 跑，数值本身没有别的意思。
const TRIAL_LIMITS: GroupLimits = GroupLimits {
    memory_bytes: Some(64 * 1024 * 1024),
    cpu_percent: Some(100),
};
const TRIAL_CORES: u32 = 1;
/// 试一次的时限。正常是几毫秒；等不到按超时算，不接着试下一种。
const TRIAL_TIMEOUT: Duration = Duration::from_secs(5);
/// （带不带 `--expand-environment=no`，带不带 `OOMPolicy`），按这个顺序试。
const TRIALS: [(bool, bool); 4] = [(true, true), (true, false), (false, true), (false, false)];

/// 探测要看的东西。正式用 [`Self::system`]，测试里换成假的。
#[derive(Debug, Clone)]
pub(super) struct ProbeInputs {
    pub systemd_run: PathBuf,
    pub systemctl: PathBuf,
    /// 宿主的 `XDG_RUNTIME_DIR`。
    pub runtime_dir: Option<OsString>,
    pub cgroup_root: PathBuf,
    pub echo_program: PathBuf,
    pub trial_timeout: Duration,
}

impl ProbeInputs {
    pub(super) fn system() -> Self {
        Self {
            systemd_run: PathBuf::from(SYSTEMD_RUN_PATH),
            systemctl: PathBuf::from(SYSTEMCTL_PATH),
            runtime_dir: std::env::var_os(ENV_RUNTIME_DIR),
            cgroup_root: PathBuf::from(CGROUP_ROOT),
            echo_program: PathBuf::from(ECHO_PROGRAM),
            trial_timeout: TRIAL_TIMEOUT,
        }
    }
}

pub(super) async fn probe_system() -> Verdict {
    probe(&ProbeInputs::system()).await
}

pub(super) async fn probe(inputs: &ProbeInputs) -> Verdict {
    if !inputs.systemd_run.is_file() {
        return Err(REASON_SYSTEMD_RUN_MISSING);
    }
    let runtime_dir = reachable_runtime_dir(inputs.runtime_dir.as_deref())
        .ok_or(REASON_USER_MANAGER_UNREACHABLE)?;
    let manager_cgroup =
        manager_cgroup(&inputs.cgroup_root, &runtime_dir).ok_or(REASON_USER_MANAGER_UNREACHABLE)?;
    let controllers = std::fs::read_to_string(manager_cgroup.join(CONTROLLERS_FILE))
        .map_err(|_| REASON_USER_MANAGER_UNREACHABLE)?;
    let delegated = |wanted: &str| controllers.split_whitespace().any(|name| name == wanted);
    if !delegated(CONTROLLER_MEMORY) {
        return Err(REASON_MEMORY_NOT_DELEGATED);
    }
    let cpu = delegated(CONTROLLER_CPU);

    let mut changed = false;
    for (literal_flag, oom_kill) in TRIALS {
        let candidate = GroupSupport {
            systemd_run: inputs.systemd_run.clone(),
            systemctl: inputs.systemctl.clone(),
            manager_cgroup: manager_cgroup.clone(),
            runtime_dir: runtime_dir.clone(),
            cpu,
            oom_kill,
            literal_flag,
        };
        match echo_trial(&candidate, inputs).await {
            Trial::Verbatim => return Ok(candidate),
            Trial::SliceUnusable => return Err(REASON_SLICE_UNUSABLE),
            Trial::Changed => changed = true,
            Trial::Refused => {}
            Trial::TimedOut => return Err(REASON_PROBE_TIMEOUT),
        }
    }
    Err(if changed {
        REASON_ARGS_NOT_VERBATIM
    } else {
        REASON_SCOPE_REFUSED
    })
}

/// 运行时目录是绝对路径、下面有用户管理器的套接字才算够得着。
pub(super) fn reachable_runtime_dir(value: Option<&OsStr>) -> Option<OsString> {
    let directory = Path::new(value?);
    let reachable = directory.is_absolute()
        && MANAGER_SOCKETS
            .iter()
            .any(|socket| directory.join(socket).exists());
    reachable.then(|| directory.as_os_str().to_owned())
}

/// 用户管理器那一层的 cgroup 目录：交下来的控制器读它的 `cgroup.controllers`（读不到就是没有用户管理器、
/// 或者不是 cgroup v2），各次调用的 slice 也在它下面。运行时目录的属主就是这个用户管理器的用户，所以
/// 用户号从目录上取，不另问系统。
pub(super) fn manager_cgroup(cgroup_root: &Path, runtime_dir: &OsStr) -> Option<PathBuf> {
    let uid = std::fs::metadata(runtime_dir).ok()?.uid();
    let manager = format!("user.slice/user-{uid}.slice/user@{uid}.service");
    Some(cgroup_root.join(manager))
}

enum Trial {
    /// 起来了，参数逐字节原样。
    Verbatim,
    /// 起来了，参数变了样。
    Changed,
    /// 没起来（这个版本不认带的选项或属性，或者管理器拒了）。
    Refused,
    /// 起来了、参数也原样，但那层 slice 不在该在的位置、计数读不懂，或者收不掉。
    SliceUnusable,
    TimedOut,
}

/// 试一次，试完把这次的 slice 收掉。
async fn echo_trial(candidate: &GroupSupport, inputs: &ProbeInputs) -> Trial {
    let Some(scope) = Scope::plan(candidate, TRIAL_LIMITS, TRIAL_CORES, &[], &next_stem()) else {
        return Trial::Refused;
    };
    let slice = scope.slice();
    let echoed = echo_through(&scope, inputs).await;
    // 程序退出以后 slice 还在（没人收就一直在）：先按正式调用的读法读一遍计数（目录不在推出来的位置、文件
    // 不在、读不懂都是读不出），再收。没起来的那几种目录本来就不在，收是空操作。
    let readable = over_limit_now(slice.directory()).is_some();
    let released = slice.release().await.is_ok();
    match echoed {
        Trial::Verbatim if !(readable && released) => Trial::SliceUnusable,
        other => other,
    }
}

/// 经这层 scope 让吐参数的程序跑一遍，看参数到没到、变没变。
async fn echo_through(scope: &Scope, inputs: &ProbeInputs) -> Trial {
    let mut args = vec![OsString::from(ECHO_FORMAT)];
    args.extend(ECHO_ARGS.iter().map(OsString::from));
    let mut command = launcher_command(Some(scope), &inputs.echo_program, args, Vec::new());
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let Ok(child) = command.spawn() else {
        return Trial::Refused;
    };
    // 超时后这个 future 被丢弃，`kill_on_drop` 结束试的那个进程。
    let waited = tokio::time::timeout(inputs.trial_timeout, child.wait_with_output()).await;
    let output = match waited {
        Ok(Ok(output)) => output,
        Ok(Err(_)) => return Trial::Refused,
        Err(_) => return Trial::TimedOut,
    };
    if !output.status.success() {
        return Trial::Refused;
    }
    if output.stdout == expected_echo().as_bytes() {
        Trial::Verbatim
    } else {
        Trial::Changed
    }
}

/// 参数原样到达时 `printf` 的输出：每个参数一行。
fn expected_echo() -> String {
    ECHO_ARGS
        .iter()
        .flat_map(|argument| [*argument, ECHO_LINE_END])
        .collect()
}

#[cfg(test)]
#[path = "linux_cgroup_probe_tests.rs"]
mod tests;
