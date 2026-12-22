//! 纯终端宿主 `stabledge-host`（方案 C 第 2 步）：不链接 tauri / WebView，只起 `AppState`、
//! sidecar 与终端回环桥。入口是 `crate::run_stabledge_host`（`src/host_bin/stabledge_host.rs`）。
//!
//! 不依赖 tauri，`gui` feature 开着时也照常编（单测与 `cargo check` 都覆盖到）；分发用的是
//! `--no-default-features` 编出来的那一份。
//!
//! 启动顺序（[`run`]）：
//!
//! 1. 宿主日志、panic hook（同图形版 `startup_steps::BOOT_STEPS`，不含开发期受控 panic）；
//! 2. 宿主锁：`host_lock_path(bridge_file::path())`，记 `HostKind::Host`，间隔 100ms、最多等 10s；
//!    被拿着就以 `HOST_EXIT_LOCKED`（75）退出。拿锁在开会话之前：别的宿主在跑时不能改写它的会话标记。
//!    非 Windows 还没有宿主锁，记一条 warn 照常启动；
//! 3. 会话标记（同图形版 `startup_steps::SETUP_PRELUDE_STEPS` 的第一步；浏览器 profile 迁移属于图形版）；
//! 4. 宿主上下文：事件走进程内总线（[`events`]），路径按应用标识自己拼（[`paths`]），
//!    `AppState` 放进进程级 `OnceLock`（[`state`]）；
//! 5. 沙箱启动目录：登记后核对五个目录都在名单里，不在就以 `HOST_EXIT_SANDBOX_UNREGISTERED`（77）退出；
//! 6. 启动期资源检查（同图形版，`host::startup`）：有致命缺失就把错误码打到标准错误、
//!    以 [`HOST_EXIT_INIT_FAILED`]（1）退出；
//! 7. 有库要做数据转换时（同图形版）先进升级进度、清掉旧 sidecar 的遗留日志，第 9 步之后收尾；
//! 8. `AppState::initialize_on`：第一步是数据版本预检，数据比本程序新（`STORAGE_SCHEMA_TOO_NEW` /
//!    `STORAGE_FORMAT_TOO_NEW`）就以 `HOST_EXIT_SCHEMA_NEWER`（76）退出，其余初始化失败以
//!    [`HOST_EXIT_INIT_FAILED`]（1）退出；错误码都打到标准错误；
//! 9. 退出来源（[`signals`]）→ 与图形版共用的后台任务（`host::startup::spawn_background_services`：
//!    终端回环桥、渠道回路、任务同步与 CLI 来源调度、对话安全档、外部任务准入与飞书补拉、沙箱恢复）
//!    → 统一同步的激活看守（[`sync_watch`]）与网络恢复看守（[`net_watch`]，这两样图形版由前端做）
//!    → 任务中心到期看守（`task_sched::headless_due`：到期点交宿主任务引擎跑；图里有它跑不了的
//!    节点时记 `skipped` + `TASK_SCHEDULE_NEEDS_GUI`，提醒终端一次）；
//! 10. 等退出原因，落退出原因后跑 `host::shutdown::run_exit_cleanup`，退出码 0。
//!
//! 图形版独有、这里不做的：窗口与托盘、浏览器 profile 迁移、壁纸恢复、主题外壳旧 DLL 清理、deep-link
//! （`stabledge://` 只注册给图形版）、任务中心里宿主引擎跑不了的节点（只记 `NEEDS_GUI`）、更新安装包清理。
//! 手机随行（配对、监听、中转、离线推送）两种宿主共用，见 `mobile::autostart`。

pub mod events;
mod net_watch;
pub mod paths;
pub mod signals;
pub mod state;
mod sync_watch;

use std::sync::Arc;
use std::time::Duration;

use stabledge_storage_locator::{
    HOST_EXIT_SANDBOX_UNREGISTERED, HOST_EXIT_SCHEMA_NEWER, NO_BREAKAWAY_ENV, NO_BREAKAWAY_VALUE,
};

use super::constants::HOST_LOG_TARGET;
use super::context::{self, HostContext};
use crate::state::AppState;
use crate::{crash, observability};

/// 初始化失败（数据版本太新以外的原因）的退出码。
pub const HOST_EXIT_INIT_FAILED: i32 = 1;
/// 正常退出。
const HOST_EXIT_OK: i32 = 0;
/// 收到 `host.shutdown` 后先等一会儿再清理：让这条请求的应答写回客户端。
const SHUTDOWN_REPLY_GRACE: Duration = Duration::from_millis(200);
/// 数据比本程序新的两个启动错误码（`observability::classify_startup_error` 的结果）。
const SCHEMA_NEWER_CODES: [&str; 2] = ["STORAGE_SCHEMA_TOO_NEW", "STORAGE_FORMAT_TOO_NEW"];

/// 跑纯终端宿主直到退出，返回进程退出码。
pub fn run() -> i32 {
    // `--log-bundle`：只读打一个日志包就退出，不拿锁、不开会话、不起 sidecar（`diag::cli`）。
    if let Some(code) = crate::diag::cli::run_from_args() {
        return code;
    }
    super::role::mark_terminal_host();
    boot();
    if let Err(code) = acquire_lock() {
        return code;
    }
    crash::begin_session(&observability::logs_dir());
    if std::env::var(NO_BREAKAWAY_ENV).as_deref() == Ok(NO_BREAKAWAY_VALUE) {
        tracing::warn!(
            target: HOST_LOG_TARGET,
            env = NO_BREAKAWAY_ENV,
            "terminal host was spawned without job breakaway; it may be killed with its parent"
        );
    }
    let host_paths = Arc::new(paths::HeadlessPaths::detect());
    let _ = context::install(HostContext::new(
        Arc::new(events::HeadlessEvents::default()),
        host_paths.clone(),
        Arc::new(state::HeadlessState),
    ));
    crate::security::sandbox::register_startup_dirs_from_host();
    if !crate::security::sandbox::all_identifier_dirs_registered(host_paths.as_ref()) {
        tracing::error!(target: HOST_LOG_TARGET, "sandbox identifier dirs are not all registered");
        eprintln!("HOST_EXIT_SANDBOX_UNREGISTERED: sandbox identifier dirs are not all registered");
        return exit_early(HOST_EXIT_SANDBOX_UNREGISTERED);
    }
    if let Err(code) = check_resources() {
        return exit_early(code);
    }
    if let Err(code) = start_state() {
        return exit_early(code);
    }
    tracing::info!(target: HOST_LOG_TARGET, "terminal host ready");
    let cause = crate::runtime::block_on(signals::wait());
    if cause == signals::ShutdownCause::Requested {
        std::thread::sleep(SHUTDOWN_REPLY_GRACE);
    }
    crash::set_exit_intent(cause.exit_reason());
    super::shutdown::run_exit_cleanup(super::try_app_state());
    signals::mark_cleaned();
    HOST_EXIT_OK
}

/// 同图形版 `startup_steps::BOOT_STEPS`：日志（再补记数据根解析、定凭据存放处）、panic hook、启动行。
fn boot() {
    observability::init_host_logging();
    crate::tui_bridge::install_missing_key_log();
    crate::storage::data_root::log_resolution();
    crate::security::keyring::credential_backend();
    crash::install_panic_hook();
    tracing::info!(target: HOST_LOG_TARGET, version = env!("CARGO_PKG_VERSION"), "Starting terminal host...");
}

/// 拿宿主锁；被别的宿主拿着时返回 `Err(75)`。macOS 是 flock（mac 分支 §63）。
#[cfg(any(windows, target_os = "macos"))]
fn acquire_lock() -> Result<(), i32> {
    use super::lock::AcquireOutcome;
    match super::lock::acquire_for_host() {
        AcquireOutcome::Acquired | AcquireOutcome::Unavailable => Ok(()),
        AcquireOutcome::Held { holder } => {
            eprintln!("HOST_EXIT_LOCKED: another host holds the host lock ({holder:?})");
            Err(stabledge_storage_locator::HOST_EXIT_LOCKED)
        }
    }
}

/// Windows / macOS 以外还没有宿主锁（Linux 的 flock 实现在后续步骤）：照常启动。
#[cfg(not(any(windows, target_os = "macos")))]
fn acquire_lock() -> Result<(), i32> {
    tracing::warn!(target: HOST_LOG_TARGET, "host lock is not implemented on this platform; starting without it");
    Ok(())
}

/// 启动期资源检查（同图形版）；有致命缺失时把错误码打到标准错误，返回退出码。
fn check_resources() -> Result<(), i32> {
    let (exe_dir, resource_dir) = super::startup::resource_dirs();
    let report = crate::resource_check::verify_critical_resources(&exe_dir, &resource_dir);
    let Some(failure) = super::startup::record_resource_report(report) else {
        return Ok(());
    };
    eprintln!("{}", failure.message);
    eprintln!("{}", failure.user_action);
    Err(HOST_EXIT_INIT_FAILED)
}

/// 数据转换（如有）→ `AppState` 初始化 → 退出来源与后台任务。升级进度的起止与图形版一致：
/// 初始化失败也收尾。
fn start_state() -> Result<(), i32> {
    use crate::storage::db::upgrade_progress::{self, StorageUpgradePhase};
    let upgrading = crate::state::storage_upgrade_pending();
    if upgrading {
        upgrade_progress::begin();
        crate::storage::legacy_debug_log::clean_during_upgrade();
    }
    let result = initialize_state().map(|()| {
        upgrade_progress::report(StorageUpgradePhase::Starting, 0, 0);
        signals::install();
        wire();
    });
    if upgrading {
        upgrade_progress::finish();
    }
    result
}

/// `AppState` 初始化；失败时记启动失败、把错误码打到标准错误，返回退出码。
fn initialize_state() -> Result<(), i32> {
    let Err(error) = AppState::initialize_on(&state::HeadlessState, None) else {
        tracing::info!(target: HOST_LOG_TARGET, "AppState initialized successfully");
        return Ok(());
    };
    let message = error.to_string();
    let failure = observability::classify_startup_error(&message);
    observability::record_startup_failure(&failure);
    tracing::error!(target: HOST_LOG_TARGET, code = %failure.code, %message, "Failed to initialize AppState");
    let code = exit_code_for(&failure.code);
    if code == HOST_EXIT_SCHEMA_NEWER {
        eprintln!("HOST_EXIT_SCHEMA_NEWER: {message}");
    } else {
        eprintln!("{}: {message}", failure.code);
    }
    eprintln!("{}", failure.user_action);
    Err(code)
}

/// 启动错误码 → 退出码。
pub fn exit_code_for(startup_code: &str) -> i32 {
    if SCHEMA_NEWER_CODES.contains(&startup_code) {
        HOST_EXIT_SCHEMA_NEWER
    } else {
        HOST_EXIT_INIT_FAILED
    }
}

/// 开过会话以后的提前退出：照常落会话结束记录（`Normal`），再返回退出码。
fn exit_early(code: i32) -> i32 {
    crash::set_exit_intent(crash::ExitReason::Normal);
    super::shutdown::run_exit_cleanup(super::try_app_state());
    code
}

/// `AppState` 就绪后的后台任务：与图形版共用一份（同序），再起统一同步的激活看守。
fn wire() {
    super::startup::spawn_background_services();
    // 统一同步：图形版由前端按「登录 + sidecar 就绪 + 企业会话」激活 / 停用，这里在宿主里看同样的条件。
    sync_watch::spawn();
    // 系统通知：图形版由前端经 `desktop_notify` 触发，这里由宿主订提醒事件自己发。
    crate::notify::spawn_headless();
    // 网络恢复：图形版由前端 `online` 触发 `sync_reconnect`，这里自己探测 UB。
    net_watch::spawn();
    // 任务中心：图引擎跑在图形版前端，这里只把到期点记 skipped 并提醒终端。
    crate::task_sched::headless_due::spawn(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_data_maps_to_76_everything_else_to_1() {
        assert_eq!(
            exit_code_for("STORAGE_SCHEMA_TOO_NEW"),
            HOST_EXIT_SCHEMA_NEWER
        );
        assert_eq!(
            exit_code_for("STORAGE_FORMAT_TOO_NEW"),
            HOST_EXIT_SCHEMA_NEWER
        );
        assert_eq!(
            exit_code_for("STORAGE_SCHEMA_UNREADABLE"),
            HOST_EXIT_INIT_FAILED
        );
        assert_eq!(exit_code_for("STARTUP_FAILED"), HOST_EXIT_INIT_FAILED);
    }

    #[test]
    fn exit_codes_are_distinct() {
        let codes = [
            HOST_EXIT_OK,
            HOST_EXIT_INIT_FAILED,
            stabledge_storage_locator::HOST_EXIT_LOCKED,
            HOST_EXIT_SCHEMA_NEWER,
            HOST_EXIT_SANDBOX_UNREGISTERED,
        ];
        for (index, code) in codes.iter().enumerate() {
            assert!(!codes[index + 1..].contains(code), "{code}");
        }
    }
}
