//! 主窗口「收起」的去处：系统有托盘就隐藏到托盘；没有托盘就走退出流程。
//!
//! 隐藏后的窗口只能从托盘图标点回来。有的桌面默认不带托盘（GNOME 要装 AppIndicator 一类扩展
//! 才有，Fedora 默认就没有），图标没处显示，隐藏等于窗口消失、程序还在后台跑。
//! 没有托盘时也不最小化：GNOME 没有任务栏，在 Fedora 44 虚拟机里实测过，最小化以后用户找不回
//! 窗口，菜单里也没有「退出」，进程一直留着退不出去。所以改走和托盘菜单「退出」同一条流程
//! （`tray_exit::request_tray_exit`）：有未保存的文件先问前端，岛形态或没有主窗口时直接退出。
//! 退出原因沿用那条流程记的 `ExitReason::TrayExit`，没有另加一种原因。
//!
//! 规则本身与平台无关（[`park_mode`]）；平台只回答「现在有没有托盘」（[`tray_available`]）。
//! Windows、macOS 的托盘是系统自带的，恒为有，行为和以前完全一样。
//! 每次收起时现查、不缓存：用户可能中途装上或关掉托盘扩展。查不出来一律按没有处理——
//! 误判成「没有」，用户本想收起窗口却退出了程序（有未保存的文件仍会先问）；
//! 误判成「有」，窗口就找不回来了。

use tauri::{Manager, Window};

/// 主窗口收起的方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParkMode {
    /// 隐藏窗口，从托盘图标恢复。
    Hide,
    /// 没地方收：走托盘菜单「退出」那条退出流程。
    Exit,
}

/// 有托盘就隐藏，没有就退出。
pub(crate) fn park_mode(tray_available: bool) -> ParkMode {
    if tray_available {
        ParkMode::Hide
    } else {
        ParkMode::Exit
    }
}

/// 收起窗口：「关闭时收进托盘」的两条路径（标题栏 × 和系统发起的关闭）都走这里。
/// 返回实际做了哪一种；走了退出流程时调用方不用再刷新托盘菜单。
pub(crate) fn park(window: &Window) -> tauri::Result<ParkMode> {
    let mode = park_mode(tray_available());
    match mode {
        ParkMode::Hide => window.hide()?,
        ParkMode::Exit => super::tray_exit::request_tray_exit(window.app_handle()),
    }
    Ok(mode)
}

/// 收起 / 恢复主窗口之后刷新托盘菜单（第一项按窗口可见与否写「隐藏」或「显示主窗口」）。
/// 其它系统上隐藏 / 显示是当场生效的，照旧当场刷新。
#[cfg(not(target_os = "linux"))]
pub(crate) fn refresh_menu_after_visibility_change(app: &tauri::AppHandle) -> tauri::Result<()> {
    let labels = super::window::snapshot_tray_labels();
    super::window::ensure_main_tray_on_main_thread(app, &labels)
}

/// 收起 / 恢复主窗口之后刷新托盘菜单，Linux 上要等窗口请求生效以后再刷。
///
/// tao 在 Linux 上的 `hide()` / `show()` 只是往 glib 通道里投一条窗口请求（默认优先级），主循环
/// 稍后才真的隐藏 / 显示；而判断可见用的 `is_visible()` 直接读 GTK 当前状态。当场刷新读到的是
/// 旧状态，收起后菜单还写「隐藏」，恢复后反过来。所以先经 `run_on_main_thread` 排到刚发出的请求
/// 后面（调用方可能不在主线程；已在主线程时它当场执行），再挂一个空闲回调：空闲优先级低于默认
/// 优先级，通道里的窗口请求一定先处理完。以上是读 tao 0.34.8、glib 0.18.5 源码得出的，待虚拟机实测。
#[cfg(target_os = "linux")]
pub(crate) fn refresh_menu_after_visibility_change(app: &tauri::AppHandle) -> tauri::Result<()> {
    let app_for_menu = app.clone();
    app.run_on_main_thread(move || {
        gio::glib::idle_add_once(move || {
            let labels = super::window::snapshot_tray_labels();
            if let Err(e) = super::window::ensure_main_tray_on_main_thread(&app_for_menu, &labels) {
                tracing::error!("failed to refresh tray menu after visibility change: {e}");
            }
        });
    })
}

/// 现在有没有地方显示托盘图标。
#[cfg(not(target_os = "linux"))]
fn tray_available() -> bool {
    true
}

/// 现在有没有地方显示托盘图标。
#[cfg(target_os = "linux")]
fn tray_available() -> bool {
    status_notifier::host_registered()
}

/// Linux 的托盘走 StatusNotifierItem 协议：应用把图标登记给会话总线上的「登记处」
/// （StatusNotifierWatcher），桌面的托盘区（StatusNotifierHost）再从登记处取图标来画。
/// 只有登记处、没有托盘区时图标照样没处显示，所以问的是登记处的
/// `IsStatusNotifierHostRegistered`，而不是登记处在不在。
///
/// 首版只支持 Wayland；X11 上老式的 XEmbed 托盘不在这里判断。
#[cfg(target_os = "linux")]
mod status_notifier {
    use gio::glib::{self, ToVariant};

    /// 登记处的总线名，也是它的接口名（各桌面都沿用 KDE 起的这个名字）。
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    const WATCHER_PATH: &str = "/StatusNotifierWatcher";
    const PROPERTIES_INTERFACE: &str = "org.freedesktop.DBus.Properties";
    const PROPERTIES_GET: &str = "Get";
    const HOST_REGISTERED: &str = "IsStatusNotifierHostRegistered";
    /// `Properties.Get` 的返回类型：一个装着属性值的 variant。
    const REPLY_TYPE: &str = "(v)";
    /// 在主线程上问，登记处卡住时最多等这么久，超时按没有托盘处理。
    const QUERY_TIMEOUT_MS: i32 = 300;
    const LOG_TARGET: &str = "stabledge::tray_presence";

    pub(super) fn host_registered() -> bool {
        match query() {
            Ok(registered) => registered,
            Err(reason) => {
                tracing::info!(target: LOG_TARGET, %reason, "tray host not found");
                false
            }
        }
    }

    /// 登记处不在（没人占这个总线名）时调用直接报错；不让总线替我们去拉起它。
    fn query() -> Result<bool, String> {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
            .map_err(|error| error.to_string())?;
        let reply_type = glib::VariantTy::new(REPLY_TYPE).map_err(|error| error.to_string())?;
        let reply = bus
            .call_sync(
                Some(WATCHER),
                WATCHER_PATH,
                PROPERTIES_INTERFACE,
                PROPERTIES_GET,
                Some(&(WATCHER, HOST_REGISTERED).to_variant()),
                Some(reply_type),
                gio::DBusCallFlags::NO_AUTO_START,
                QUERY_TIMEOUT_MS,
                gio::Cancellable::NONE,
            )
            .map_err(|error| error.to_string())?;
        reply
            .get::<(glib::Variant,)>()
            .and_then(|(value,)| value.get::<bool>())
            .ok_or_else(|| format!("unexpected reply: {reply}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_to_tray_when_a_tray_is_there() {
        assert_eq!(park_mode(true), ParkMode::Hide);
    }

    #[test]
    fn exits_when_there_is_no_tray() {
        assert_eq!(park_mode(false), ParkMode::Exit);
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn tray_is_always_there_outside_linux() {
        assert!(tray_available());
        assert_eq!(park_mode(tray_available()), ParkMode::Hide);
    }

    /// 没有会话总线（容器里）或没有登记处时不能崩、不能卡住；答案是什么取决于跑测试的机器，不断言。
    #[cfg(target_os = "linux")]
    #[test]
    fn asking_for_a_tray_answers_within_budget() {
        const BUDGET: std::time::Duration = std::time::Duration::from_secs(5);
        let started = std::time::Instant::now();
        let _ = tray_available();
        assert!(started.elapsed() < BUDGET);
    }
}
