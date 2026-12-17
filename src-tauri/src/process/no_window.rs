//! Windows child-process console suppression.
//!
//! Any host-launched helper process that is not meant to be user-facing should go
//! through this module before spawn/output/status. On Windows this applies
//! `CREATE_NO_WINDOW`; on other platforms it is a no-op.
//!
//! This is the only place that spells the flag value. Launchers that do not take a
//! `Command` (the AppContainer launcher `rappct::launch::LaunchOptions::creation_flags`)
//! read it through [`windows_creation_flags`]. `scripts/check-host-spawn-no-window.mjs`
//! fails the gate when a spawn site bypasses this module.
//!
//! Never combine these flags with `DETACHED_PROCESS` or `CREATE_NEW_CONSOLE`: plugin and
//! helper processes talk over piped stdio, and `CREATE_NO_WINDOW` is ignored together
//! with either of them.

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Create the process with its primary thread suspended, so it can be put into a Job
/// before running a single instruction (see `process::suspended`).
#[cfg(target_os = "windows")]
const CREATE_SUSPENDED: u32 = 0x0000_0004;
/// Background maintenance (e.g. repacking sandbox shadow repositories) must not compete with the
/// user's foreground work for CPU; child processes (`pack-objects`) inherit this class.
#[cfg(target_os = "windows")]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

pub(crate) fn apply_std(cmd: &mut std::process::Command) {
    apply_std_impl(cmd);
}

pub(crate) fn apply_tokio(cmd: &mut tokio::process::Command) {
    apply_tokio_impl(cmd);
}

/// `std::process::Command::new` followed by [`apply_std`], for call sites that build and run
/// the command in one expression chain.
pub(crate) fn std_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    apply_std(&mut cmd);
    cmd
}

/// `tokio::process::Command::new` followed by [`apply_tokio`].
pub(crate) fn tokio_command(program: impl AsRef<std::ffi::OsStr>) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    apply_tokio(&mut cmd);
    cmd
}

/// Like [`apply_tokio`], plus below-normal CPU priority on Windows. Only for long-running
/// background maintenance that the user did not wait on; a no-op elsewhere.
pub(crate) fn apply_tokio_background(cmd: &mut tokio::process::Command) {
    apply_tokio_background_impl(cmd);
}

/// Like [`apply_tokio`], plus `CREATE_SUSPENDED`: the caller adopts the child into a Job
/// by PID and resumes it afterwards. Overwrites earlier creation flags. Windows only,
/// because suspended creation (and its resume step) only exists there.
#[cfg(target_os = "windows")]
pub(crate) fn apply_tokio_suspended(cmd: &mut tokio::process::Command) {
    cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
}

/// Raw `dwCreationFlags` for launchers that call `CreateProcessW` themselves instead of
/// taking a `Command` (rappct's AppContainer launcher). A GUI host has no console, so a
/// console child (node.exe / python.exe) launched without this gets its own visible
/// conhost window.
#[cfg(target_os = "windows")]
pub(crate) const fn windows_creation_flags() -> u32 {
    CREATE_NO_WINDOW
}

#[cfg(target_os = "windows")]
fn apply_std_impl(cmd: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn apply_std_impl(_cmd: &mut std::process::Command) {}

#[cfg(target_os = "windows")]
fn apply_tokio_impl(cmd: &mut tokio::process::Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn apply_tokio_impl(_cmd: &mut tokio::process::Command) {}

#[cfg(target_os = "windows")]
fn apply_tokio_background_impl(cmd: &mut tokio::process::Command) {
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
}

#[cfg(not(target_os = "windows"))]
fn apply_tokio_background_impl(_cmd: &mut tokio::process::Command) {}

#[cfg(all(test, target_os = "windows"))]
#[path = "no_window_tests.rs"]
mod tests;
