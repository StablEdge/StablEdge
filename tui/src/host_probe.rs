//! 启动前先看本机的 StablEdge 是什么状态，尤其是「同一个应用在跑，但没有终端桥」：
//! 旧版图形版（0.4.5 及以前、Win10 版）就是这样。本模块和 `ui/old_gui.rs` 说的「旧」都是这个
//! 旧图形版，和老式控制台的兼容显示（`term::console_kind`、`RenderProfile::legacy`）无关。
//!
//! 这时候不能自己起宿主。宿主（图形版、`--headless`）都装了 tauri 的单实例插件
//! （tauri-plugin-single-instance 2.4.1，`src/platform_impl/windows.rs`）：
//! - 启动时用 `CreateMutexW` 建名为 `<identifier>-sim` 的互斥量（第 65–70 行）。
//! - 发现它已存在（第 72 行，`ERROR_ALREADY_EXISTS`），就按 `<identifier>-sic` / `-siw`
//!   找到先起的那个实例的窗口（第 74 行），把参数用 `WM_COPYDATA` 发过去，
//!   然后调 `app.cleanup_before_exit()` 和 `std::process::exit(0)`（第 91–94 行）。
//!
//! 拉起的 `--headless` 起来就退，客户端只能干等到超时。
//!
//! 所以桥连不上时，先只读地看一眼那把锁：用 `OpenMutexW` 打开，不用 `CreateMutexW`，
//! 后者会把锁建出来并占住。锁在，就说明同一份数据上已经有一个实例；再起一个，要么被插件
//! 退掉，要么（没找到窗口时）两个实例同时写一份数据。判定写成纯函数 [`classify`]，平台探测
//! 只有 Windows 有实现，其他平台返回「没在跑」，行为和以前一样。
//!
//! 方案 C 起另看宿主锁（[`host_lock`]，0.4.6 起的宿主都拿），与互斥量取「或」：老图形版不拿锁，
//! 只能靠互斥量看出来；锁被拿着而桥一直连不上时，说明按锁里记的宿主种类选，不再说成「旧图形版」。

use std::time::{Duration, Instant};

use serde_json::Value;

use crate::bridge::{self, Bridge};
use crate::handshake::Failure;
use crate::i18n::tf;

mod host_lock;

/// 三个仓库（正式版、Win10 版、内部版）的 `tauri.conf.json` 用的是同一个 identifier；
/// Me 档是自己的 identifier，按形态取自 [`crate::flavor`]。
pub use crate::flavor::APP_IDENTIFIER;
/// 单实例插件给互斥量加的后缀。
const MUTEX_SUFFIX: &str = "-sim";
/// 从这个版本起，图形版带终端桥，终端版能和它同时用。
pub const MIN_SHARED_HOST_VERSION: &str = "0.4.6";
/// 锁在、桥还没起来时最多等多久：新版图形版刚打开，桥要过一会儿才起来。
pub const OCCUPIED_GRACE: Duration = Duration::from_secs(5);
const OCCUPIED_POLL: Duration = Duration::from_millis(500);
/// 说明页文案里版本号的占位符名。
pub const VERSION_PARAM: &str = "version";
const KEY_DETECTED: &str = "tui:legacyHost.detected";

/// 桥连得怎么样。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeProbe {
    /// 连上并通过了 `hello`。
    Connected,
    /// 连上了，但宿主拒绝了本客户端的协议版本。
    Incompatible,
    /// 没有桥文件、端口不通、令牌不对……
    Unreachable,
}

/// 本机 StablEdge 的状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostState {
    /// 有能连的宿主。
    Ready,
    /// 有宿主在跑，但版本谈不拢：照旧给升级提示。
    Incompatible,
    /// 同一个应用在跑，但没有可连的桥（旧版图形版，或者新版刚打开、桥还没起来）。
    OldGui,
    /// 什么都没在跑：可以拉起宿主。
    Absent,
}

/// 只根据桥和单实例锁两样判定，不碰系统（单测覆盖四种情况）。
pub fn classify(bridge: BridgeProbe, instance_running: bool) -> HostState {
    match (bridge, instance_running) {
        (BridgeProbe::Connected, _) => HostState::Ready,
        (BridgeProbe::Incompatible, _) => HostState::Incompatible,
        (BridgeProbe::Unreachable, true) => HostState::OldGui,
        (BridgeProbe::Unreachable, false) => HostState::Absent,
    }
}

/// 现在的状态。桥连得上时不再去看锁；连不上时宿主锁和单实例互斥量有一样在就算在跑。
pub fn probe() -> HostState {
    let bridge = probe_bridge();
    let running = bridge == BridgeProbe::Unreachable && (host_lock_held() || same_app_running());
    classify(bridge, running)
}

/// 宿主锁这会儿有没有人拿着（`--stop-host` 也用它等宿主退干净）。
pub fn host_lock_held() -> bool {
    host_lock::lock_state(&host_lock::lock_path()).held()
}

fn probe_bridge() -> BridgeProbe {
    match bridge::try_bridge() {
        Ok(_) => BridgeProbe::Connected,
        Err(Failure::Incompatible(_)) => BridgeProbe::Incompatible,
        Err(Failure::Retry(_)) => BridgeProbe::Unreachable,
    }
}

/// 单实例插件的互斥量名：`com.agent-desktop.app-sim`。
pub fn mutex_name() -> String {
    format!("{APP_IDENTIFIER}{MUTEX_SUFFIX}")
}

/// 同一个应用有没有实例在跑：单实例插件的互斥量在不在。
pub fn same_app_running() -> bool {
    mutex_exists(&mutex_name())
}

#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(text)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// 只读地打开一个已命名的互斥量，打得开（或者存在但没权限）就算存在。
/// 插件建锁时没加 `Global\` 前缀，锁在当前会话的命名空间里，这里用同一个名字打开。
#[cfg(windows)]
fn mutex_exists(name: &str) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, FALSE};
    use windows_sys::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};

    let name = wide(name);
    // SAFETY: `name` 以 0 结尾，调用期间一直有效；拿到的句柄当场关掉，不留着。
    let handle = unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, FALSE, name.as_ptr()) };
    if handle.is_null() {
        // 锁不存在是 ERROR_FILE_NOT_FOUND；存在但权限不够（别的完整性级别建的）也算在跑。
        let error = std::io::Error::last_os_error().raw_os_error();
        return error.and_then(|code| u32::try_from(code).ok()) == Some(ERROR_ACCESS_DENIED);
    }
    // SAFETY: `handle` 是上面 OpenMutexW 刚返回的有效句柄，只关这一次。
    unsafe {
        CloseHandle(handle);
    }
    true
}

/// 其他平台的单实例机制不同，不探测（行为和以前一样）。
#[cfg(not(windows))]
fn mutex_exists(_name: &str) -> bool {
    false
}

/// 锁在、桥没起来时：在 [`OCCUPIED_GRACE`] 内反复连桥。连上了照常用；
/// 版本谈不拢时是 `Err(Some(升级提示))`；一直连不上时，宿主锁被拿着是 `Err(Some(按种类选的说明))`，
/// 没人拿锁（只有互斥量，即旧版图形版）是 `Err(None)`。
pub fn wait_for_occupied() -> Result<(Bridge, Value), Option<String>> {
    let deadline = Instant::now() + OCCUPIED_GRACE;
    loop {
        match bridge::try_bridge() {
            Ok(connected) => return Ok(connected),
            Err(Failure::Incompatible(hint)) => return Err(Some(hint)),
            Err(Failure::Retry(_)) => {}
        }
        if Instant::now() >= deadline {
            return Err(host_lock::held_text(&host_lock::lock_path()));
        }
        std::thread::sleep(OCCUPIED_POLL);
    }
}

/// 宿主锁这会儿被谁拿着的说明（图形版 / 其他宿主）；没人拿着为 `None`。
pub fn lock_held_text() -> Option<String> {
    host_lock::held_text(&host_lock::lock_path())
}

/// 说明页第一句：检测到的情况和需要的版本。
pub fn old_gui_summary() -> String {
    tf(KEY_DETECTED, &[(VERSION_PARAM, MIN_SHARED_HOST_VERSION)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_covers_all_four_states() {
        assert_eq!(classify(BridgeProbe::Connected, true), HostState::Ready);
        assert_eq!(classify(BridgeProbe::Connected, false), HostState::Ready);
        assert_eq!(
            classify(BridgeProbe::Incompatible, true),
            HostState::Incompatible
        );
        assert_eq!(
            classify(BridgeProbe::Incompatible, false),
            HostState::Incompatible
        );
        assert_eq!(classify(BridgeProbe::Unreachable, true), HostState::OldGui);
        assert_eq!(classify(BridgeProbe::Unreachable, false), HostState::Absent);
    }

    #[test]
    fn mutex_name_matches_the_single_instance_plugin() {
        // tauri-plugin-single-instance 2.4.1 windows.rs：format!("{id}-sim")。
        let expected = if cfg!(feature = "me") {
            "com.stabledge.me-sim"
        } else {
            "com.agent-desktop.app-sim"
        };
        assert_eq!(mutex_name(), expected);
    }

    /// 用一把只属于本测试的锁走一遍：没有 → 建出来看得见 → 关掉又看不见。
    /// 不用真名字，免得本机开着图形版时结果不定。
    #[cfg(windows)]
    #[test]
    fn an_existing_lock_is_seen_and_a_missing_one_is_not() {
        use windows_sys::Win32::Foundation::{CloseHandle, FALSE};
        use windows_sys::Win32::System::Threading::CreateMutexW;

        let name = format!("stabledge-tui-probe-test-{}", std::process::id());
        assert!(!mutex_exists(&name));
        let wide_name = wide(&name);
        // SAFETY: 名字以 0 结尾、调用期间有效；句柄下面关掉。
        let handle = unsafe { CreateMutexW(std::ptr::null(), FALSE, wide_name.as_ptr()) };
        assert!(!handle.is_null());
        assert!(mutex_exists(&name));
        // SAFETY: 上面刚建的有效句柄，只关一次。
        unsafe {
            CloseHandle(handle);
        }
        assert!(!mutex_exists(&name));
    }

    #[cfg(not(windows))]
    #[test]
    fn other_platforms_never_report_a_running_instance() {
        assert!(!same_app_running());
    }
}
