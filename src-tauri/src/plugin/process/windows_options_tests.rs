//! 沙箱 Worker 启动参数必须带 `no_window` 的 creation flags（0.4.6 发版阻塞：卡片首次调用 Worker 时弹出
//! node 控制台窗口）。rappct 不建 AppContainer 就拿不到真实进程，这里断言交给它的 `LaunchOptions`。

use std::path::Path;

use rappct::launch::{LaunchOptions, StdioConfig};
use windows_sys::Win32::System::Threading::{
    CREATE_NEW_CONSOLE, CREATE_NO_WINDOW, DETACHED_PROCESS,
};

use super::worker_launch_options;
#[cfg(feature = "gui")]
use crate::commands::plugins::topbar::topbar_worker_policy;
#[cfg(feature = "gui")]
use crate::plugin::manifest::{PluginWorkerExecutionPolicy, PluginWorkerIsolation};
#[cfg(feature = "gui")]
use crate::plugin_worker::policy::launches_in_os_sandbox;
#[cfg(feature = "gui")]
use crate::plugin_worker::policy::tests::worker;
use crate::process::no_window::windows_creation_flags;

#[cfg(feature = "gui")]
const PLUGIN_ROOT: &str = r"C:\plugins\demo";
const NODE_EXE: &str = r"C:\runtime\node\node.exe";
const PYTHON_EXE: &str = r"C:\runtime\python\python.exe";
const NODE_ENTRY: &str = r"C:\plugins\demo\payload\workers\main.mjs";
const PYTHON_ENTRY: &str = r"C:\plugins\demo\payload\workers\main.py";
const EXECUTABLE_ENTRY: &str = r"C:\plugins\demo\payload\workers\main.exe";
const MEMORY_MB: u32 = 128;
const CPU_PERCENT: u32 = 10;
const NODE_PERMISSION_FLAG: &str = "--permission";
const PYTHON_ISOLATED_FLAG: &str = "-I";
const PLUGIN_MODE_ARG: &str = "\"--stabledge-plugin\"";

fn assert_hides_console_and_keeps_pipes(options: &LaunchOptions) {
    assert_eq!(options.creation_flags, windows_creation_flags());
    assert_eq!(options.creation_flags & CREATE_NO_WINDOW, CREATE_NO_WINDOW);
    assert_eq!(
        options.creation_flags & (DETACHED_PROCESS | CREATE_NEW_CONSOLE),
        0,
        "detaching flags would break the stdio pipes"
    );
    assert!(matches!(options.stdio, StdioConfig::Pipe));
    assert!(!options.suspended);
}

fn cmdline(options: &LaunchOptions) -> &str {
    options.cmdline.as_deref().expect("command line")
}

#[test]
fn node_sandbox_worker_hides_console() {
    let options = worker_launch_options(
        Path::new(NODE_ENTRY),
        Some(Path::new(NODE_EXE)),
        MEMORY_MB,
        CPU_PERCENT,
    )
    .expect("options");
    assert_hides_console_and_keeps_pipes(&options);
    assert_eq!(options.exe, Path::new(NODE_EXE));
    assert!(cmdline(&options).contains(NODE_PERMISSION_FLAG));
    assert!(cmdline(&options).ends_with(PLUGIN_MODE_ARG));
}

#[test]
fn python_sandbox_worker_hides_console() {
    let options = worker_launch_options(
        Path::new(PYTHON_ENTRY),
        Some(Path::new(PYTHON_EXE)),
        MEMORY_MB,
        CPU_PERCENT,
    )
    .expect("options");
    assert_hides_console_and_keeps_pipes(&options);
    assert!(cmdline(&options).contains(PYTHON_ISOLATED_FLAG));
}

#[test]
fn executable_sandbox_worker_hides_console() {
    let options = worker_launch_options(Path::new(EXECUTABLE_ENTRY), None, MEMORY_MB, CPU_PERCENT)
        .expect("options");
    assert_hides_console_and_keeps_pipes(&options);
    assert_eq!(options.exe, Path::new(EXECUTABLE_ENTRY));
}

/// 卡片：`plugin_starter_card_invoke` / `starter.list` 刷新 → `host_request`（档位取
/// `topbar_worker_policy`）→ `WorkerBroker::invoke` → `GlobalWorkerManager::invoke_plugin` →
/// `spawn_off_runtime` → `spawn`（`launches_in_os_sandbox`）→ `plugin::process::spawn_worker` →
/// `spawn_windows` → `worker_launch_options`。卡片只在图形版里有，这条随 `topbar` 门控。
#[cfg(feature = "gui")]
#[test]
fn starter_card_worker_launch_hides_console() {
    for declared in [
        PluginWorkerExecutionPolicy::Sandbox,
        PluginWorkerExecutionPolicy::Trusted,
    ] {
        let card_worker = worker(PluginWorkerIsolation::SandboxedPlugin, declared);
        let policy = topbar_worker_policy(std::slice::from_ref(&card_worker), &card_worker.id);
        assert!(launches_in_os_sandbox(policy), "{declared:?}");
        let entrypoint = Path::new(PLUGIN_ROOT).join(&card_worker.entrypoint);
        let options = worker_launch_options(
            &entrypoint,
            Some(Path::new(NODE_EXE)),
            card_worker.resource_limits.memory_mb,
            card_worker.resource_limits.cpu_percent,
        )
        .expect("options");
        assert_hides_console_and_keeps_pipes(&options);
        assert!(cmdline(&options).contains(NODE_PERMISSION_FLAG));
    }
}

#[test]
fn script_worker_without_runtime_fails_before_launch() {
    let missing_runtime =
        worker_launch_options(Path::new(NODE_ENTRY), None, MEMORY_MB, CPU_PERCENT);
    assert!(missing_runtime.is_err());
}
