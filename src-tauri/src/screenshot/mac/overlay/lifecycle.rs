//! 覆盖层的一生（主线程）：建窗、先把首帧画进后备缓冲再一起现身、焦点给光标所在的屏、
//! 拍窗口快照；关闭时收起窗口。对应 Windows 版 `thread.rs`。

use std::cell::RefCell;
use std::time::Instant;

use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSCursor, NSEvent};

use super::frame::Frame;
use super::text::Text;
use super::ui::{self, with_ui, Screen, Ui};
use super::{snap, window, Launch};
use crate::screenshot::codes::{retry, SCREENSHOT_OVERLAY_FAILED};
use crate::screenshot::engine::input::Input;
use crate::screenshot::engine::mosaic::ColorCache;
use crate::screenshot::engine::palette;
use crate::screenshot::engine::press::CursorKind;
use crate::screenshot::engine::state::{ScreenInfo, Stage};
use crate::screenshot::mac::flow;

pub(super) fn open(mtm: MainThreadMarker, launch: Launch) {
    // 排队期间会话已结束（取消、看门超时）：不建窗。
    if !flow::is_current(&launch.session_id) {
        return;
    }
    // 上一次的覆盖层还在（不该有）：先收掉，免得两套窗口叠在一起。
    teardown();
    let (app, session_id) = (launch.app.clone(), launch.session_id.clone());
    let (started, captured) = (launch.started, launch.captured);
    if let Err(reason) = build(mtm, launch) {
        teardown();
        tracing::warn!(%session_id, %reason, "screenshot overlay failed");
        crate::runtime::spawn_background(async move {
            let _ = flow::end_failed(&app, &session_id, retry(SCREENSHOT_OVERLAY_FAILED, reason));
        });
        return;
    }
    let created = Instant::now();
    // 窗口还没上屏时同步画首帧（进后备缓冲），现身那一刻就是冻结画面。
    let windows = with_ui(|ui| {
        ui.screens
            .iter()
            .map(|screen| screen.window.clone())
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    for window in &windows {
        window.display();
    }
    for window in &windows {
        window.orderFrontRegardless();
    }
    bring_to_front(mtm);
    let shown = Instant::now();
    flow::mark_shown(&session_id);
    let millis = |from: Instant, to: Instant| to.saturating_duration_since(from).as_millis();
    tracing::info!(
        session_id = %session_id,
        capture_ms = millis(started, captured),
        windows_ms = millis(captured, created),
        first_paint_ms = millis(created, shown),
        total_ms = millis(started, shown),
        "screenshot overlay shown"
    );
    // 吸附用的窗口快照放在现身之后拍，不占首帧时间。
    let screens = with_ui(|ui| {
        ui.screens
            .iter()
            .map(|screen| (screen.layout, screen.monitor))
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    let snapshot = snap::snapshot(&screens);
    ui::update(|stage| stage.set_windows(snapshot));
    point_at_cursor();
}

fn build(mtm: MainThreadMarker, launch: Launch) -> Result<(), String> {
    let main_height = launch
        .screens
        .iter()
        .find(|screen| screen.layout.main)
        .map(|screen| screen.layout.bounds.size.height)
        .ok_or("main display not captured")?;
    let mut screens = Vec::with_capacity(launch.screens.len());
    for (index, grabbed) in launch.screens.into_iter().enumerate() {
        let monitor = grabbed.monitor;
        let frame = Frame::new(grabbed.bgra, monitor.width, monitor.height)?;
        let (window, view) = window::create(
            mtm,
            index,
            &grabbed.layout,
            main_height,
            monitor.scale_factor,
        );
        screens.push(Screen {
            window,
            view,
            layout: grabbed.layout,
            monitor,
            frame,
            mosaic_cache: RefCell::new(ColorCache::new()),
        });
    }
    let infos = screens
        .iter()
        .map(|screen| ScreenInfo {
            size: screen.frame.size(),
            scale: screen.monitor.scale_factor,
        })
        .collect();
    ui::install(Ui {
        app: launch.app,
        session_id: launch.session_id,
        user_root: launch.user_root,
        palette: palette::for_theme(launch.dark),
        locale: launch.locale,
        text: Text::default(),
        // 吸附用的窗口快照在现身之后补上（`set_windows`）。
        stage: Stage::new(infos, launch.brush, Vec::new()),
        screens,
        cursor: CursorKind::Cross,
        ime_screen: None,
        marked: String::new(),
        timer_seq: 0,
        timers: Vec::new(),
    });
    Ok(())
}

/// 光标所在的屏（Cocoa 屏幕坐标）；都不在时给第一块（主屏）。
fn screen_under_cursor() -> usize {
    let mouse = NSEvent::mouseLocation();
    with_ui(|ui| {
        ui.screens.iter().position(|screen| {
            let frame = screen.window.frame();
            mouse.x >= frame.origin.x
                && mouse.x < frame.origin.x + frame.size.width
                && mouse.y >= frame.origin.y
                && mouse.y < frame.origin.y + frame.size.height
        })
    })
    .flatten()
    .unwrap_or(0)
}

/// 本应用提到前台，全部覆盖窗口提到最前，键盘给光标所在那块屏（Esc / Enter 落在那里）。
pub(super) fn bring_to_front(mtm: MainThreadMarker) {
    let Some(screens) = with_ui(|ui| ui.views()) else {
        return;
    };
    // 最低支持 macOS 12：`activate` 要 14 起才有。
    #[allow(deprecated)]
    NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
    for view in &screens {
        if let Some(window) = view.window() {
            window.orderFrontRegardless();
        }
    }
    if let Some(view) = screens.get(screen_under_cursor()) {
        view.take_keyboard();
    }
    NSCursor::crosshairCursor().set();
}

/// 现身时光标已经在某块屏上：补一次移动，放大镜和吸附高亮马上出来（Windows 上窗口出现在
/// 光标下时系统会补发 `WM_MOUSEMOVE`，mac 不会）。
fn point_at_cursor() {
    let index = screen_under_cursor();
    let Some(view) =
        with_ui(|ui| ui.screens.get(index).map(|screen| screen.view.clone())).flatten()
    else {
        return;
    };
    let Some(window) = view.window() else {
        return;
    };
    let mouse = NSEvent::mouseLocation();
    let frame = window.frame();
    let in_window =
        objc2_foundation::NSPoint::new(mouse.x - frame.origin.x, mouse.y - frame.origin.y);
    let local = view.convertPoint_fromView(in_window, None);
    let point = super::input_map::point_of(local.x, local.y, view.scale());
    ui::dispatch(index, Input::PointerMove { point });
}

/// 收起全部覆盖窗口、丢掉状态（先摘掉状态：收窗过程中回调进来的事件都不再处理）。
pub(super) fn teardown() {
    let Some(state) = ui::uninstall() else {
        return;
    };
    for screen in &state.screens {
        if let Some(context) = screen.view.inputContext() {
            context.discardMarkedText();
        }
        screen.window.orderOut(None);
        screen.window.close();
    }
    NSCursor::arrowCursor().set();
    drop(state);
}
