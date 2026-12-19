//! 端到端用例（配真启动器、真 `systemd-run`，全部 `#[ignore]`）共用的东西：环境变量给的启动器和期望值，
//! 从宿主这边看一个进程在哪个 cgroup、那个 cgroup 的上限是多少、用户管理器里还留没留本进程建的 slice。
//!
//! 这里都是直接读 `/proc` 和 `/sys/fs/cgroup`，不经被测的代码：被测的代码自己推出来的路径不拿来当证据。
//!
//! 两个环境变量：
//!
//! - `STABLEDGE_SBX_E2E_BIN`：已被 AppArmor 放行建 user namespace 的 `stabledge-sandbox` 的绝对路径
//!   （和 `src-tauri/sandbox-launcher/tests/support/e2e.rs` 的 `E2E_BIN_ENV` 同名）。
//! - `STABLEDGE_SBX_E2E_GROUP_EXPECT`：只有整组上限的用例要。这台机器上该得出什么，由跑测试的脚本自己看
//!   系统后给：`cpu`（给得出，cpu 也交给了用户）、`no_cpu`（给得出，但 cpu 没交给用户，只有内存那一项）、
//!   或者一个 `CGROUP_*` 原因码（给不出）。测试不自己猜，免得「探测说给不出」被当成通过。

use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::policy::group_memory_bytes;

const E2E_BIN_ENV: &str = "STABLEDGE_SBX_E2E_BIN";
const EXPECT_ENV: &str = "STABLEDGE_SBX_E2E_GROUP_EXPECT";
pub(super) const EXPECT_CPU: &str = "cpu";
pub(super) const EXPECT_NO_CPU: &str = "no_cpu";
const PROC_DIR: &str = "/proc";
const PROC_SELF: &str = "/proc/self";
const CGROUP_ROOT: &str = "/sys/fs/cgroup";
const CGROUP_V2_PREFIX: &str = "0::";
const SCOPE_SUFFIX: &str = ".scope";
const SLICE_SUFFIX: &str = ".slice";
const CPU_MAX_FILE: &str = "cpu.max";
const MEMORY_MAX_FILE: &str = "memory.max";
const SWAP_MAX_FILE: &str = "memory.swap.max";
/// `cpu.max` 没设配额时的开头。
const CPU_UNSET: &str = "max";
const POLL: Duration = Duration::from_millis(50);
/// 等脚本跑起来、等收场，最多各这么久。
const DEADLINE: Duration = Duration::from_secs(10);

pub(super) fn real_launcher() -> PathBuf {
    let Some(value) = std::env::var_os(E2E_BIN_ENV).filter(|value| !value.is_empty()) else {
        panic!("需要环境变量 {E2E_BIN_ENV}：已被 AppArmor 放行的 stabledge-sandbox 的绝对路径");
    };
    let path = PathBuf::from(value);
    assert!(path.is_file(), "{E2E_BIN_ENV} 指向的文件不存在");
    path
}

/// 跑测试的脚本给的期望值，见文件头。
pub(super) fn expectation() -> String {
    std::env::var(EXPECT_ENV)
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| panic!("需要环境变量 {EXPECT_ENV}，见 linux_e2e_support.rs 文件头"))
}

/// 这台机器上调用该不该套上 scope：整组上限给得出就套（内存那一项每次都给）。
pub(super) fn scope_expected() -> bool {
    [EXPECT_CPU, EXPECT_NO_CPU].contains(&expectation().as_str())
}

/// 这台机器上 scope 该不该带 CPU 配额。
pub(super) fn cpu_quota_expected() -> bool {
    expectation() == EXPECT_CPU
}

/// 一个进程所在的 cgroup（从宿主看的整条路径）。
fn cgroup_of(pid_dir: &Path) -> Option<String> {
    let text = fs::read_to_string(pid_dir.join("cgroup")).ok()?;
    text.lines()
        .find_map(|line| line.strip_prefix(CGROUP_V2_PREFIX))
        .map(str::to_owned)
}

pub(super) fn own_cgroup() -> String {
    cgroup_of(Path::new(PROC_SELF)).expect("this process's cgroup")
}

pub(super) fn cgroup_dir(cgroup: &str) -> PathBuf {
    Path::new(CGROUP_ROOT).join(cgroup.trim_start_matches('/'))
}

/// 是不是一次调用自己的 scope：名字是 scope，并且不是测试进程自己待的那个 cgroup（经 ssh 跑测试时，
/// 测试进程自己就待在一个会话 scope 里，光看后缀分不出来）。
pub(super) fn is_a_scope_of_its_own(cgroup: &str) -> bool {
    cgroup.ends_with(SCOPE_SUFFIX) && cgroup != own_cgroup()
}

/// 命令行带这个标记的进程：各自的命令行（参数之间是 NUL）和所在的 cgroup。
pub(super) fn processes_with(marker: &str) -> Vec<(String, String)> {
    let Ok(entries) = fs::read_dir(PROC_DIR) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let cmdline = fs::read(entry.path().join("cmdline")).ok()?;
            let cmdline = String::from_utf8_lossy(&cmdline).into_owned();
            let cgroup = cgroup_of(&entry.path())?;
            cmdline.contains(marker).then_some((cmdline, cgroup))
        })
        .collect()
}

/// 命令行带这个标记的进程各自所在的 cgroup（去重）。
pub(super) fn cgroups_of_processes_with(marker: &str) -> Vec<String> {
    let mut found: Vec<String> = processes_with(marker)
        .into_iter()
        .map(|(_, cgroup)| cgroup)
        .collect();
    found.sort();
    found.dedup();
    found
}

/// 等到 `done` 说好了；超过期限就失败。
pub(super) async fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + DEADLINE;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        tokio::time::sleep(POLL).await;
    }
}

/// 趁 scope 还在的时候读下来的几个上限（原文）。scope 带着 `--collect`，调用一结束就没了。
#[derive(Debug)]
pub(super) struct ScopeLimits {
    cpu_max: Option<String>,
    memory_max: Option<String>,
    swap_max: Option<String>,
}

impl ScopeLimits {
    pub(super) fn read(cgroup: &str) -> Self {
        let dir = cgroup_dir(cgroup);
        let read = |name: &str| fs::read_to_string(dir.join(name)).ok();
        Self {
            cpu_max: read(CPU_MAX_FILE),
            memory_max: read(MEMORY_MAX_FILE),
            swap_max: read(SWAP_MAX_FILE),
        }
    }

    /// 内存上限是每进程上限推出来的那个数，不许换页；CPU 配额在该有的机器上是百分比乘核数，不该有的机器
    /// 上没写进去。
    pub(super) fn assert_as_planned(&self, per_process_bytes: u64, cpu_percent: u32) {
        let group_bytes = group_memory_bytes(per_process_bytes).to_string();
        let memory_max = self.memory_max.as_deref().map(str::trim);
        assert_eq!(memory_max, Some(group_bytes.as_str()));
        assert_eq!(self.swap_max.as_deref().map(str::trim), Some("0"));
        if !cpu_quota_expected() {
            // cpu 没交给用户：scope 里没有这个文件，或者有也是没设（`max`）。
            let cpu_max = self.cpu_max.as_deref().unwrap_or(CPU_UNSET);
            assert!(cpu_max.starts_with(CPU_UNSET), "cpu.max: {cpu_max}");
            return;
        }
        let cpu_max = self.cpu_max.as_deref().expect("cpu.max of the scope");
        let mut fields = cpu_max.split_whitespace();
        let quota: u64 = fields.next().and_then(|v| v.parse().ok()).expect("quota");
        let period: u64 = fields.next().and_then(|v| v.parse().ok()).expect("period");
        let cores = std::thread::available_parallelism()
            .map_or(1, |count| u64::try_from(count.get()).unwrap_or(u64::MAX));
        // 百分比是占整台机器的份额：配额 / 周期 ＝ 百分比 × 核数 / 100。
        assert_eq!(quota * 100, u64::from(cpu_percent) * cores * period);
    }
}

/// 用户管理器的 `app.slice` 下面，名字说是本进程建的 slice（`app-stabledge<本进程号>t…`）现在还在的。
/// 每次调用结束都该是空的。
pub(super) fn own_slices_left() -> Vec<String> {
    let uid = fs::metadata(PROC_SELF).expect("this process").uid();
    let app_slice = cgroup_dir(&format!(
        "user.slice/user-{uid}.slice/user@{uid}.service/app.slice"
    ));
    let prefix = format!("app-stabledge{}t", std::process::id());
    let mut left: Vec<String> = fs::read_dir(app_slice)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(&prefix) && name.ends_with(SLICE_SUFFIX))
        .collect();
    left.sort();
    left
}

/// 调用（或 Worker）结束以后：带标记的进程都没了；该套 scope 的机器上，本进程建的 slice 一个不留
/// （scope 在 slice 里面，slice 没了它也没了）。
pub(super) async fn assert_nothing_left(marker: &str) {
    wait_until("结束后沙箱里的进程还在", || {
        processes_with(marker).is_empty()
    })
    .await;
    if scope_expected() {
        wait_until("结束后这次用的 slice 还留着", || {
            own_slices_left().is_empty()
        })
        .await;
    }
}
