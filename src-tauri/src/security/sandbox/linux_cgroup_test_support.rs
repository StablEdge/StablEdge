//! 整组资源上限的测试用的假机器：一个假的 `systemd-run`（shell 脚本）、一个假的 `systemctl`、一个假的运行时
//! 目录、一棵假的 cgroup 树。假 `systemd-run` 记下收到的参数和环境，再按测试给的两段 shell 决定认不认、怎么跑
//! 后面的程序；认了的话像真的一样把 `--slice=` 点名的那层 slice 建出来（一个目录，里面一份计数全 0 的
//! `memory.events`），它不会自己消失。假 `systemctl` 记下每次收到的参数，默认把点名的 slice 目录删掉、返回 0，
//! 测试可以换成别的表现（[`Machine::on_stop`]）。
//!
//! 收日志的和端到端用例也用的那两样在 `linux_cgroup_test_shared.rs`。
//!
//! 只验证宿主这一侧（带什么参数、怎么认结果）。真 `systemd-run` 的行为由虚拟机里的端到端用例管。

use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::PathBuf;
use std::time::Duration;

use tempfile::TempDir;

use super::super::super::linux_test_support::wait_until_runnable;
use super::probe::ProbeInputs;
use super::GroupSupport;

const SCRIPT_NAME: &str = "fake-systemd-run";
const SYSTEMCTL_NAME: &str = "fake-systemctl";
const SCRIPT_MODE: u32 = 0o755;
const FILE_STOPS: &str = "systemctl.calls";
const FILE_STOP_ENV: &str = "systemctl.env";
/// 假 `systemctl` 每次读这个文件里的 shell 语句来执行；没有这个文件就按默认（删目录、返回 0）。换表现只写这个
/// 数据文件，不改脚本本身（刚写完的脚本立刻执行会碰上「文件正忙」）。
const FILE_STOP_BEHAVIOR: &str = "systemctl.behavior";
const APP_SLICE: &str = "app.slice";
const RUNTIME_DIR_NAME: &str = "runtime";
const CGROUP_DIR_NAME: &str = "cgroup";
const SOCKET_NAME: &str = "bus";
const FILE_CALLS: &str = "calls";
const FILE_LAST_ARGS: &str = "last.args";
const FILE_LAST_ENV: &str = "last.env";
const ECHO_PROGRAM: &str = "/usr/bin/printf";
pub(super) const TRIAL_TIMEOUT: Duration = Duration::from_secs(10);

/// 什么都认：不挑参数。
pub(super) const ACCEPTS_ALL: &str = ":";
/// 不认 `--expand-environment=no` 的版本：带了就报错退出。
pub(super) const REJECTS_LITERAL_FLAG: &str = "[ $literal = yes ] && exit 1";
/// 不认 scope 上的 `OOMPolicy` 的版本。
pub(super) const REJECTS_OOM_POLICY: &str = "[ $oom = yes ] && exit 1";
/// 原样执行后面的程序（真 `systemd-run --scope` 也是变成它）。
pub(super) const RUNS_VERBATIM: &str = "exec \"$@\"";
/// 假 `systemctl` 的几种表现：报错；说成了但目录还在；一直不返回。
pub(super) const STOP_FAILS: &str = "exit 1";
pub(super) const STOP_LEAVES_IT_THERE: &str = "exit 0";
pub(super) const STOP_HANGS: &str = "exec sleep 600";
/// 假 `systemd-run` 的 `run` 里用：把这次调用那层 slice 的计数写成「整组超限、杀了一个进程」。
pub(super) const MARKS_OVER_LIMIT: &str =
    "printf 'low 0\\nhigh 0\\nmax 9\\noom 1\\noom_kill 1\\n' > \"$slice_dir/memory.events\"";
/// 三台实测的控制器读数：24.04 和 Fedora 44 的，22.04 的。
pub(super) const CONTROLLERS_WITH_CPU: &str = "cpu memory pids\n";
pub(super) const CONTROLLERS_WITHOUT_CPU: &str = "memory pids\n";

pub(super) struct Machine {
    root: TempDir,
}

impl Machine {
    /// `check`、`run` 是 shell 语句。`check` 在记完参数之后跑，能看 `$literal`、`$oom`（这次带没带
    /// `--expand-environment=no`、`OOMPolicy`，值是 `yes`／`no`）；`run` 跑的时候 `"$@"` 已经是 `--`
    /// 后面的程序和参数，`$slice_dir` 是这次调用那层 slice 的目录（已经建好）。`controllers` 是用户管理器
    /// 那一层 `cgroup.controllers` 的内容，`None` 是没有这个文件。
    pub(super) fn new(check: &str, run: &str, controllers: Option<&str>) -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        // 环境被宿主清空，脚本自己给 PATH；不 export，所以不会出现在记下的环境里。
        let script = format!(
            "#!/bin/sh\n\
             PATH=/usr/bin:/bin\n\
             dir=${{0%/*}}\n\
             [ \"$1\" = __ready ] && exit 0\n\
             echo x >> \"$dir/{FILE_CALLS}\"\n\
             printf '%s\\n' \"$@\" > \"$dir/{FILE_LAST_ARGS}\"\n\
             env > \"$dir/{FILE_LAST_ENV}\"\n\
             literal=no\n\
             oom=no\n\
             slice=none.slice\n\
             for arg in \"$@\"; do\n\
             case \"$arg\" in\n\
             --expand-environment=no) literal=yes ;;\n\
             OOMPolicy=*) oom=yes ;;\n\
             --slice=*) slice=${{arg#--slice=}} ;;\n\
             --) break ;;\n\
             esac\n\
             done\n\
             {check}\n\
             uid=$(id -u)\n\
             slice_dir=\"$dir/{CGROUP_DIR_NAME}/user.slice/user-$uid.slice/user@$uid.service/{APP_SLICE}/$slice\"\n\
             mkdir -p \"$slice_dir\"\n\
             printf 'low 0\\nhigh 0\\nmax 0\\noom 0\\noom_kill 0\\n' > \"$slice_dir/memory.events\"\n\
             while [ \"$1\" != -- ]; do shift; done\n\
             shift\n\
             {run}\n\
             exit 99\n"
        );
        let path = root.path().join(SCRIPT_NAME);
        fs::write(&path, script).expect("write fake systemd-run");
        fs::set_permissions(&path, fs::Permissions::from_mode(SCRIPT_MODE)).expect("chmod");
        wait_until_runnable(&path);

        // 参数是 `--user stop <slice 名>`。
        let systemctl = format!(
            "#!/bin/sh\n\
             PATH=/usr/bin:/bin\n\
             dir=${{0%/*}}\n\
             [ \"$1\" = __ready ] && exit 0\n\
             printf '%s\\n' \"$*\" >> \"$dir/{FILE_STOPS}\"\n\
             env > \"$dir/{FILE_STOP_ENV}\"\n\
             [ -f \"$dir/{FILE_STOP_BEHAVIOR}\" ] && . \"$dir/{FILE_STOP_BEHAVIOR}\"\n\
             uid=$(id -u)\n\
             rm -rf \"$dir/{CGROUP_DIR_NAME}/user.slice/user-$uid.slice/user@$uid.service/{APP_SLICE}/$3\"\n\
             exit 0\n"
        );
        let path = root.path().join(SYSTEMCTL_NAME);
        fs::write(&path, systemctl).expect("write fake systemctl");
        fs::set_permissions(&path, fs::Permissions::from_mode(SCRIPT_MODE)).expect("chmod");
        wait_until_runnable(&path);

        let runtime_dir = root.path().join(RUNTIME_DIR_NAME);
        fs::create_dir(&runtime_dir).expect("create runtime dir");
        fs::write(runtime_dir.join(SOCKET_NAME), "").expect("create socket placeholder");
        if let Some(controllers) = controllers {
            let uid = fs::metadata(&runtime_dir).expect("runtime dir").uid();
            let manager = root
                .path()
                .join(CGROUP_DIR_NAME)
                .join(format!("user.slice/user-{uid}.slice/user@{uid}.service"));
            fs::create_dir_all(&manager).expect("create cgroup tree");
            fs::write(manager.join("cgroup.controllers"), controllers).expect("write controllers");
        }
        Self { root }
    }

    pub(super) fn systemd_run(&self) -> PathBuf {
        self.root.path().join(SCRIPT_NAME)
    }

    pub(super) fn runtime_dir(&self) -> OsString {
        self.root.path().join(RUNTIME_DIR_NAME).into_os_string()
    }

    pub(super) fn systemctl(&self) -> PathBuf {
        self.root.path().join(SYSTEMCTL_NAME)
    }

    pub(super) fn cgroup_root(&self) -> PathBuf {
        self.root.path().join(CGROUP_DIR_NAME)
    }

    /// 用户管理器那一层的 cgroup 目录（和假 `systemd-run` 建 slice 的位置对得上）。
    pub(super) fn manager_cgroup(&self) -> PathBuf {
        let uid = fs::metadata(self.runtime_dir()).expect("runtime dir").uid();
        self.cgroup_root()
            .join(format!("user.slice/user-{uid}.slice/user@{uid}.service"))
    }

    /// 现在还在的 slice（`app.slice` 下面的目录名），按名字排好。
    pub(super) fn slices(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.manager_cgroup().join(APP_SLICE))
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// 手工放一个 slice 目录（清残留的用例用），返回它的路径。
    pub(super) fn plant_slice(&self, name: &str) -> PathBuf {
        let directory = self.manager_cgroup().join(APP_SLICE).join(name);
        fs::create_dir_all(&directory).expect("create slice dir");
        directory
    }

    /// 从下一次起，假 `systemctl` 记完参数以后改成执行这段 shell（见 `STOP_*`）。
    pub(super) fn on_stop(&self, shell: &str) {
        fs::write(self.root.path().join(FILE_STOP_BEHAVIOR), shell).expect("write behavior");
    }

    /// 假 `systemctl` 到现在收到的各次参数，每次一行（`--user stop <slice 名>`）。
    pub(super) fn stops(&self) -> Vec<String> {
        fs::read_to_string(self.root.path().join(FILE_STOPS))
            .map(|text| text.lines().map(str::to_owned).collect())
            .unwrap_or_default()
    }

    /// 假 `systemctl` 最近一次看到的环境。
    pub(super) fn stop_env(&self) -> Vec<String> {
        self.lines_of(FILE_STOP_ENV)
    }

    pub(super) fn inputs(&self) -> ProbeInputs {
        ProbeInputs {
            systemd_run: self.systemd_run(),
            systemctl: self.systemctl(),
            runtime_dir: Some(self.runtime_dir()),
            cgroup_root: self.cgroup_root(),
            echo_program: PathBuf::from(ECHO_PROGRAM),
            trial_timeout: TRIAL_TIMEOUT,
        }
    }

    /// 这台假机器上探出来该是的能力。
    pub(super) fn support(&self, cpu: bool, oom_kill: bool, literal_flag: bool) -> GroupSupport {
        GroupSupport {
            systemd_run: self.systemd_run(),
            systemctl: self.systemctl(),
            manager_cgroup: self.manager_cgroup(),
            runtime_dir: self.runtime_dir(),
            cpu,
            oom_kill,
            literal_flag,
        }
    }

    /// 假 `systemd-run` 被调了几次。
    pub(super) fn calls(&self) -> usize {
        fs::read_to_string(self.root.path().join(FILE_CALLS))
            .map(|text| text.lines().count())
            .unwrap_or(0)
    }

    /// 最近一次收到的参数，一行一个。
    pub(super) fn last_args(&self) -> Vec<String> {
        self.lines_of(FILE_LAST_ARGS)
    }

    /// 最近一次看到的环境，每行 `名字=值`。
    pub(super) fn last_env(&self) -> Vec<String> {
        self.lines_of(FILE_LAST_ENV)
    }

    fn lines_of(&self, name: &str) -> Vec<String> {
        fs::read_to_string(self.root.path().join(name))
            .expect("the fake program was called")
            .lines()
            .map(str::to_owned)
            .collect()
    }
}
