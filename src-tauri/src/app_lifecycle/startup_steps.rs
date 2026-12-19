//! 冷启动步骤表：[`BOOT_STEPS`] 每个进程都跑，[`SETUP_PRELUDE_STEPS`] 只有第一实例跑。
//!
//! 为什么分两张表：单实例插件在 Builder 的插件初始化阶段才拒掉第二实例（再点一次图标、
//! 开机启动项重复拉起、双击关联文件、点 `stabledge://` 链接），`boot()` 早于它，第二实例会
//! 把 `boot()` 跑完，但被拒后进不了 `setup`。会话标记（重写 `exit-history.jsonl`、改写
//! `session.json` 的会话号与 PID）和浏览器 profile 冷启动迁移若放在 `boot()`，第二实例就会
//! 把正在运行的第一实例判成异常结束、让它之后真崩溃时对不上会话号，或在第一实例运行中
//! 搬它的浏览器 profile。所以这两步放到 `setup_app` 开头。
//!
//! 这里只靠「进没进 setup」区分实例，不在 `boot()` 里另判已有实例（命名互斥体之类只在
//! Windows 成立）。e2e 多实例模式（`STABLEDGE_E2E_FAKE_LLM=1`，见 `register_plugins`）不注册
//! 单实例插件，每个进程都会走 setup，各自在自己的 e2e 数据根里开会话、做 profile 预处理。

use std::path::Path;

use crate::{commands, crash, observability};

/// 冷启动的一步；执行体见 [`execute_live`]，用例换成只写临时目录的执行器。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StartupStep {
    /// 宿主日志，随后补记 e2e 数据根覆盖是否生效，再定凭据存放处（只探测、不落盘）。Unix 上
    /// 建日志目录之前先把数据根建成 / 收紧到只有本人能进（`data_root::secure_root`），结果随
    /// 覆盖情况一起记。
    InitHostLogging,
    /// 全局 panic hook。
    InstallPanicHook,
    /// 开发期受控 panic（release 为 no-op）。
    DevPanic,
    AnnounceStart,
    /// 判定上次会话怎么结束、写本次会话标记。
    BeginSession,
    /// 浏览器 profile 冷启动检测与待定迁移。
    PrepareBrowserProfiles,
}

/// 每个进程都执行，包括随后被单实例插件拒掉的第二实例，所以不能写任何属于「本次会话」的落盘状态。
///
/// panic hook 必须早于 `tauri::Builder`：插件初始化与 setup 阶段的同步 panic（包括
/// "非 Tokio 上下文 spawn" 类回归，P3-3）都要被它捕获并落到 `<config_dir>/logs/crash/`。
/// 受控 panic 只验证这个 hook，留在这里；它早于会话开始，所以不会留下退出原因记录。
pub(super) const BOOT_STEPS: &[StartupStep] = &[
    StartupStep::InitHostLogging,
    StartupStep::InstallPanicHook,
    StartupStep::DevPanic,
    StartupStep::AnnounceStart,
];

/// `setup_app` 的第一件事，只有第一实例（e2e 多实例模式下每个进程）执行。
///
/// 必须早于 setup 里的启动期资源检查与 `AppState::initialize`：资源缺失时 setup 提前返回、
/// 进程照常停在失败页，会话得在那之前开始，退出时的结束记录才有标记可配；AppState 就绪后才会
/// 建浏览器标签 WebView，profile 迁移要在那之前做完。会话先开：迁移中途 panic 也能记进本次会话。
pub(super) const SETUP_PRELUDE_STEPS: &[StartupStep] = &[
    StartupStep::BeginSession,
    StartupStep::PrepareBrowserProfiles,
];

/// 按表里的顺序逐步执行。
pub(super) fn run_steps(steps: &[StartupStep], mut execute: impl FnMut(StartupStep)) {
    for &step in steps {
        execute(step);
    }
}

pub(super) fn run_boot() {
    run_steps(BOOT_STEPS, execute_live);
}

pub(super) fn run_setup_prelude() {
    run_steps(SETUP_PRELUDE_STEPS, execute_live);
}

fn execute_live(step: StartupStep) {
    match step {
        StartupStep::InitHostLogging => {
            #[cfg(unix)]
            crate::storage::data_root::secure_root();
            observability::init_host_logging();
            crate::tui_bridge::install_missing_key_log();
            crate::storage::data_root::log_resolution();
            // 在任何凭据存取之前定下来；改存文件时这里写一行提示。
            crate::security::keyring::credential_backend();
        }
        StartupStep::InstallPanicHook => crash::install_panic_hook(),
        StartupStep::DevPanic => crash::maybe_trigger_dev_panic(),
        StartupStep::AnnounceStart => tracing::info!("Starting StablEdge..."),
        StartupStep::BeginSession => crash::begin_session(&observability::logs_dir()),
        StartupStep::PrepareBrowserProfiles => {
            prepare_browser_profiles(&crate::storage::data_root::config_dir());
        }
    }
}

/// 浏览器 profile 冷启动检测与待定迁移。此时没有任何 WebView 绑在旧共享 profile 或默认身份
/// 目录上（主窗口用 Tauri 自己的数据目录，浏览器标签要等 AppState 就绪后才建），两者都是冷的。
fn prepare_browser_profiles(config_dir: &Path) {
    if let Err(error) = commands::browser_profile::initialize_legacy_profile_detection(config_dir) {
        tracing::error!(error = %error, "detect legacy browser profile failed");
    }
    if let Err(error) = commands::browser_profile::apply_pending_profile_migration(config_dir) {
        // Fail closed: the legacy profile remains untouched and the account-scoped target is
        // never partially activated. The settings UI can retry or choose a fresh profile.
        tracing::error!(error = %error, "cold browser profile migration failed");
    }
}

#[cfg(test)]
#[path = "startup_steps_tests.rs"]
mod tests;
