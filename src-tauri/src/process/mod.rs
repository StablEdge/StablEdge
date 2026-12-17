// 图形版专用（收到信号走点叉那条退出路，要 tauri）；纯终端宿主的信号在 `host::headless::signals`。
#[cfg(all(target_os = "linux", feature = "gui"))]
pub(crate) mod exit_signals;
pub(crate) mod host_job;
#[cfg(target_os = "linux")]
pub(crate) mod host_watchdog;
pub(crate) mod no_window;
pub(crate) mod output;
pub(crate) mod powershell_utf8;
pub(crate) mod process_tree;
pub(crate) mod spawn_thread;
#[cfg(target_os = "windows")]
pub(crate) mod suspended;
#[cfg(all(test, target_os = "windows"))]
pub(crate) mod tree_test_support;
#[cfg(target_os = "windows")]
pub(crate) mod windows_job;
