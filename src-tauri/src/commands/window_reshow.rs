//! 把收起（隐藏）的工作区窗口重新显示。
//!
//! Linux（GNOME / mutter）：隐藏会把窗口撤掉，再显示时 mutter 当「首次显示」处理。它默认开着
//! auto-maximize：首次显示时面积超过工作区 80% 的窗口直接最大化（mutter `src/core/window.c`
//! 的 `MAX_UNMAXIMIZED_WINDOW_AREA`，与窗口有没有系统标题栏无关）。默认 1280×800 的窗口在
//! 1920×1080 上不到门槛，在 1366×768、1280×800 这类小屏上超过，于是从托盘叫回就变最大化
//! （已知问题补录 #11）。
//!
//! 所以显示前：窗口隐藏着、原本不是最大化、面积超过门槛时先缩小。宽取工作区的 `SHRINK_RATIO`，
//! 但不小于窗口最小宽度；高按面积预算 `TARGET_AREA_RATIO` 反算，再夹到最小高度。先把最小尺寸算进去：
//! 否则缩出的宽比下限小，会被窗口管理器夹回下限，面积又超门槛（1280×800 上 1088 被夹回 1100，
//! 12-09 p0464c 验收实测仍被最大化）。预算比 0.8 留出余量，是因为 Wayland 下 `work_area()` 拿到的是整块屏，
//! 没扣掉 Dock 和顶栏，而 mutter 拿真实工作区比。
//! 原本就是最大化的照旧回到最大化。其它平台隐藏不撤窗口，直接显示。
//!
//! X11（12-10 Xorg 实测 #11-X）：只在显示前缩小不够。隐藏的窗口没有映射，mutter 映射时仍按缩小前的
//! 大尺寸判断，照样自动最大化；还原后是缩小后的尺寸。所以缩小过的窗口显示后隔
//! `AUTO_MAXIMIZE_CHECK_DELAY` 再看一次：被最大化了就还原，并设回缩小后的尺寸。Wayland 上这一步不会触发。
//!
//! 托盘（补录 #6）：Linux 上被别的窗口压着的窗口也算「可见」，第一项写「隐藏」会让用户
//! 没法一步把它叫到前面，所以恒为「显示主窗口」（收起用标题栏 ×）；叫回时经
//! `single_instance_linux::present_from_tray` 带时间戳 present。

use tauri::{Runtime, Window};

#[cfg(any(target_os = "linux", test))]
use tauri::{PhysicalPosition, PhysicalSize};

/// mutter 自动最大化的面积门槛：窗口面积超过工作区面积的这个比例就最大化。
#[cfg(any(target_os = "linux", test))]
const AUTO_MAXIMIZE_AREA_RATIO: f64 = 0.8;
/// 缩小后宽度占工作区宽度的比例（不小于窗口最小宽度）。
#[cfg(any(target_os = "linux", test))]
const SHRINK_RATIO: f64 = 0.85;
/// 缩小后的面积预算：占 `work_area()` 面积的比例。Wayland 下 `work_area()` 是整块屏，GNOME 的 Dock 和
/// 顶栏在 1280×800 上吃掉约 9%，按真实工作区算也要低于 0.8，所以取 0.65（真实约 71%）。
#[cfg(any(target_os = "linux", test))]
const TARGET_AREA_RATIO: f64 = 0.65;
/// 缩小过的窗口显示后隔这么久看有没有被自动最大化（映射和状态变更通常几十毫秒内到）。
#[cfg(target_os = "linux")]
const AUTO_MAXIMIZE_CHECK_DELAY: std::time::Duration = std::time::Duration::from_millis(500);

/// 显示一个可能隐藏着的工作区窗口（托盘叫回、二次启动叫回都走这里）。
pub(crate) fn show<R: Runtime>(window: &Window<R>) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    let shrunk = fit_before_remap(window);
    window.show()?;
    #[cfg(target_os = "linux")]
    if let Some(size) = shrunk {
        undo_auto_maximize(window.clone(), size);
    }
    Ok(())
}

/// 托盘叫回后把窗口放到最前：Linux 带时间戳 present，其它平台 `set_focus`。
pub(crate) fn focus_from_tray<R: Runtime>(window: &Window<R>) {
    #[cfg(target_os = "linux")]
    crate::single_instance_linux::present_from_tray(window);
    #[cfg(not(target_os = "linux"))]
    let _ = window.set_focus();
}

/// 托盘第一项是不是「隐藏」：窗口可见时是；Linux 上恒为「显示主窗口」。
pub(crate) fn tray_toggle_hides(window_visible: bool) -> bool {
    window_visible && !cfg!(target_os = "linux")
}

/// Linux：隐藏着、不是最大化、面积超过门槛的窗口，显示前先缩小；缩小了就返回缩小后的尺寸。
/// 可见的窗口不会重新映射；读不到状态时按「不动」处理。
#[cfg(target_os = "linux")]
fn fit_before_remap<R: Runtime>(window: &Window<R>) -> Option<PhysicalSize<u32>> {
    if window.is_visible().unwrap_or(true) || window.is_maximized().unwrap_or(true) {
        return None;
    }
    let size = window.outer_size().ok()?;
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let min = min_physical_size(window);
    let target = fitted_size(size, monitor?.work_area().size, min)?;
    match window.set_size(target) {
        Ok(()) => {
            tracing::info!(
                label = window.label(),
                width = target.width,
                height = target.height,
                "window shrunk before reshow to avoid auto-maximize"
            );
            Some(target)
        }
        Err(error) => {
            tracing::warn!(label = window.label(), %error, "shrink before reshow failed");
            None
        }
    }
}

/// 显示后隔 `AUTO_MAXIMIZE_CHECK_DELAY` 看一次：窗口被自动最大化了（X11 上 mutter 按旧尺寸判断），
/// 就还原、设回 `size`，并在工作区里居中。居中是因为 mutter 还原到的是大尺寸时记下的位置，
/// 只改大小时右边会出屏，标题栏右端的按钮看不到（12-10 p0464f 复测：1280×800 上 x=217、右边到 1317）。
/// tauri 的窗口操作要经事件循环来回，放到阻塞线程里等。
#[cfg(target_os = "linux")]
fn undo_auto_maximize<R: Runtime>(window: Window<R>, size: PhysicalSize<u32>) {
    drop(crate::runtime::spawn_blocking(move || {
        std::thread::sleep(AUTO_MAXIMIZE_CHECK_DELAY);
        if !window.is_maximized().unwrap_or(false) {
            return;
        }
        let label = window.label();
        let work = window
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| *m.work_area());
        let restored = window.unmaximize().and_then(|()| window.set_size(size));
        let moved = match (&restored, work) {
            (Ok(()), Some(work)) => window
                .set_position(centered_position(work.position, work.size, size))
                .is_ok(),
            _ => false,
        };
        match restored {
            Ok(()) => tracing::info!(
                label,
                centered = moved,
                "auto-maximized on reshow; restored"
            ),
            Err(error) => tracing::warn!(label, %error, "undo auto-maximize failed"),
        }
    }));
}

/// 尺寸为 `size` 的窗口在工作区（左上角 `origin`、大小 `work`）里居中时的左上角；放不下的一边贴工作区
/// 左边 / 上边，保证标题栏和左上角看得到。
#[cfg(any(target_os = "linux", test))]
fn centered_position(
    origin: PhysicalPosition<i32>,
    work: PhysicalSize<u32>,
    size: PhysicalSize<u32>,
) -> PhysicalPosition<i32> {
    let offset = |work: u32, side: u32| i32::try_from(work.saturating_sub(side) / 2).unwrap_or(0);
    PhysicalPosition::new(
        origin.x + offset(work.width, size.width),
        origin.y + offset(work.height, size.height),
    )
}

/// 窗口的最小尺寸（物理像素）：配置里有这个 label 就取它的下限；新开的工作区窗口不在配置里，
/// 它们和主窗口同一个下限（`window_workspace` 照 `tauri.conf.json` 的 main 声明），取第一个声明了下限的
/// 窗口配置。都没有就不设下限。
#[cfg(target_os = "linux")]
fn min_physical_size<R: Runtime>(window: &Window<R>) -> PhysicalSize<u32> {
    use tauri::utils::config::WindowConfig;
    use tauri::Manager;
    let windows = &window.config().app.windows;
    let min_of = |config: &WindowConfig| config.min_width.zip(config.min_height);
    let (width, height) = windows
        .iter()
        .find(|config| config.label == window.label())
        .and_then(min_of)
        .or_else(|| windows.iter().find_map(min_of))
        .unwrap_or((0.0, 0.0));
    let scale = window.scale_factor().unwrap_or(1.0);
    let physical = |side: f64| (side * scale).ceil() as u32;
    PhysicalSize::new(physical(width), physical(height))
}

/// 窗口面积超过工作区面积的门槛比例时，返回缩小后的尺寸；否则 `None`。
/// 宽：工作区的 `SHRINK_RATIO`，不小于 `min`；高：面积预算除以宽，不小于 `min`。每边都不超过原尺寸。
#[cfg(any(target_os = "linux", test))]
fn fitted_size(
    window: PhysicalSize<u32>,
    work: PhysicalSize<u32>,
    min: PhysicalSize<u32>,
) -> Option<PhysicalSize<u32>> {
    let area = |size: PhysicalSize<u32>| f64::from(size.width) * f64::from(size.height);
    if area(window) <= area(work) * AUTO_MAXIMIZE_AREA_RATIO {
        return None;
    }
    let width = ((f64::from(work.width) * SHRINK_RATIO).floor() as u32)
        .max(min.width)
        .min(window.width);
    let budget = area(work) * TARGET_AREA_RATIO;
    let height = ((budget / f64::from(width.max(1))).floor() as u32)
        .max(min.height)
        .min(window.height);
    Some(PhysicalSize::new(width, height))
}

#[cfg(test)]
#[path = "window_reshow_tests.rs"]
mod tests;
