//! 沙箱 Worker 的 AppContainer 启动参数（仅 Windows）。
//!
//! 插件 Provider（`PluginManager`）、卡片 / 顶栏 / 定时触发经 broker → `GlobalWorkerManager`
//! 的沙箱档 Worker，最终都由 [`super::spawn_windows`] 拿这里的 `LaunchOptions` 交给 rappct。
//! 单独成文件是为了不建 AppContainer 也能测它：`creation_flags` 必须取自
//! `crate::process::no_window`——宿主是 GUI 进程、自己没有控制台，漏了这一项，node.exe /
//! python.exe 会被系统配一个可见的 conhost 窗口（0.4.6 发版阻塞，0.4.5 同样受影响）。

use std::ffi::OsString;
use std::path::Path;

use rappct::launch::{JobLimits, LaunchOptions, StdioConfig};

use super::super::executable_and_args;

/// Worker 进入插件模式的参数，追加在全部运行时参数与入口脚本之后。
const PLUGIN_MODE_ARG: &str = "--stabledge-plugin";
const BYTES_PER_MB: usize = 1024 * 1024;
const ENV_INSTANCE_ID: &str = "STABLEDGE_PLUGIN_INSTANCE_ID";
const ENV_HANDSHAKE_TOKEN: &str = "STABLEDGE_PLUGIN_HANDSHAKE_TOKEN";
const ENV_DATA_DIR: &str = "STABLEDGE_PLUGIN_DATA_DIR";
/// AppContainer 的 `CreateProcessW` 要从环境块里解析用户档案路径来定位
/// 容器目录（`%LOCALAPPDATA%\Packages\...`）；`merge_parent_env` 只补
/// SystemRoot/PATH 等七个键，缺了下面这些会直接报
/// ERROR_ENVVAR_NOT_FOUND(203)。
const PROFILE_ENV_KEYS: [&str; 6] = [
    "ALLUSERSPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "SystemDrive",
    "USERPROFILE",
];

/// 沙箱 Worker 的启动参数：可执行文件、命令行、工作目录、Job 限额、stdio 管道与
/// 隐藏控制台的 creation flags。环境块由 [`worker_environment`] 另行填入。
pub(super) fn worker_launch_options(
    entrypoint: &Path,
    runtime_executable: Option<&Path>,
    memory_mb: u32,
    cpu_percent: u32,
) -> std::io::Result<LaunchOptions> {
    let (executable, mut args) = executable_and_args(entrypoint, runtime_executable)?;
    args.push(PLUGIN_MODE_ARG.into());
    let package_root = entrypoint.parent().unwrap_or(entrypoint);
    Ok(LaunchOptions {
        cmdline: Some(windows_command_line(&executable, &args)),
        exe: executable,
        cwd: Some(package_root.to_path_buf()),
        // 插件只靠 stdin/stdout 与宿主通信，必须是管道；creation flags 里也就不能出现
        // DETACHED_PROCESS / CREATE_NEW_CONSOLE（见 `no_window` 模块说明）。
        stdio: StdioConfig::Pipe,
        join_job: Some(JobLimits {
            memory_bytes: Some(memory_mb as usize * BYTES_PER_MB),
            cpu_rate_percent: Some(cpu_percent),
            kill_on_job_close: true,
        }),
        creation_flags: crate::process::no_window::windows_creation_flags(),
        ..Default::default()
    })
}

/// 沙箱 Worker 的环境块：父进程基础变量 + 握手变量 + AppContainer 必需的档案变量，
/// 按变量名不区分大小写排序。
pub(super) fn worker_environment(
    instance_id: &str,
    handshake_token: &str,
    data_dir: Option<&Path>,
) -> Vec<(OsString, OsString)> {
    let mut env = rappct::launch::merge_parent_env(vec![
        (ENV_INSTANCE_ID.into(), instance_id.into()),
        (ENV_HANDSHAKE_TOKEN.into(), handshake_token.into()),
    ]);
    if let Some(data_dir) = data_dir {
        env.push((ENV_DATA_DIR.into(), data_dir.as_os_str().into()));
    }
    for key in PROFILE_ENV_KEYS {
        if !env.iter().any(|(name, _)| name == key) {
            if let Some(value) = std::env::var_os(key) {
                env.push((key.into(), value));
            }
        }
    }
    // Unicode 环境块必须按变量名不区分大小写有序，乱序同样报 203。
    env.sort_by(|a, b| {
        a.0.to_ascii_lowercase()
            .to_string_lossy()
            .cmp(&b.0.to_ascii_lowercase().to_string_lossy())
    });
    env
}

fn windows_command_line(executable: &Path, args: &[OsString]) -> String {
    // lpCommandLine 的第一个 token 必须是 argv[0]（程序名）：子进程按
    // “程序名 + 参数”解析命令行。历史实现省略了 argv[0]，导致第一个真实
    // 参数被子进程吞作程序名——Node 会把脚本路径吞掉并将 `--stabledge-plugin`
    // 当作未知选项而秒退，Python 则静默丢失 `-I` 隔离开关。
    std::iter::once(executable.as_os_str().to_os_string())
        .chain(args.iter().cloned())
        .map(|value| format!("\"{}\"", value.to_string_lossy().replace('"', "\\\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
#[path = "windows_options_tests.rs"]
mod tests;
