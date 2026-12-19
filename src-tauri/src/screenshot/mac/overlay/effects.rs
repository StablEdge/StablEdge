//! 执行状态机给出的副作用（同 Windows 版 `effects.rs`）。分两步：借着状态时记下要做的事
//! （[`outcome`]），放开借用之后再做（[`settle`]）：AppKit 调用可能同步回调视图。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use dispatch2::{DispatchQueue, DispatchTime};
use objc2::rc::Retained;

use super::ui::{self, with_ui, Ui};
use super::view::OverlayView;
use super::{clipboard, commit, cursor};
use crate::screenshot::engine::geometry::Point;
use crate::screenshot::engine::input::{Input, Timer};
use crate::screenshot::engine::state::Effect;
use crate::screenshot::engine::tools::Brush;
use crate::screenshot::mac::settings;

/// 一个要起的一次性定时器：屏号、哪个、多久、代号。
type PendingTimer = (usize, Timer, u32, u64);
/// 输入法换视图：从哪个视图解开、接到哪个视图上（都可能没有）。
type ImeSwitch = (Option<Retained<OverlayView>>, Option<Retained<OverlayView>>);

/// 状态机这一下的结果，放开借用之后交 [`settle`] 执行。
pub(super) struct Outcome {
    effects: Vec<Effect>,
    views: Vec<Retained<OverlayView>>,
    ime: Option<ImeSwitch>,
    /// 正在打字的视图：插入点可能动了，让输入法候选窗跟上。
    editing: Option<Retained<OverlayView>>,
    timers: Vec<PendingTimer>,
    session_id: String,
}

/// 收下状态机给的副作用：记住指针形状、输入法该不该换视图、给定时器发代号。
pub(super) fn outcome(ui: &mut Ui, effects: Vec<Effect>) -> Outcome {
    let mut timers = Vec::new();
    for effect in &effects {
        match *effect {
            Effect::SetCursor(kind) => ui.cursor = kind,
            Effect::StartTimer { screen, timer, ms } => {
                ui.timer_seq += 1;
                let seq = ui.timer_seq;
                ui.timers.retain(|(key, _)| *key != (screen, timer));
                ui.timers.push(((screen, timer), seq));
                timers.push((screen, timer, ms, seq));
            }
            _ => {}
        }
    }
    let view_of = |index: usize| ui.screens.get(index).map(|screen| screen.view.clone());
    let editing = ui.stage.editing_on();
    let ime = (editing != ui.ime_screen).then(|| {
        let change = (ui.ime_screen.and_then(view_of), editing.and_then(view_of));
        ui.ime_screen = editing;
        // 换屏或不打字了：没上屏的组字丢掉（同 Windows 版）。
        ui.marked.clear();
        change
    });
    Outcome {
        views: ui.views(),
        editing: editing.and_then(view_of),
        ime,
        timers,
        session_id: ui.session_id.clone(),
        effects,
    }
}

/// 放开借用之后：输入法先跟着文字框换视图，再执行副作用。
pub(super) fn settle(outcome: Outcome) {
    if let Some((off, on)) = &outcome.ime {
        if let Some(context) = off.as_ref().and_then(|view| view.inputContext()) {
            context.discardMarkedText();
        }
        if let Some(view) = on {
            view.take_keyboard();
        }
    }
    if let Some(context) = outcome
        .editing
        .as_ref()
        .and_then(|view| view.inputContext())
    {
        context.invalidateCharacterCoordinates();
    }
    for (screen, timer, ms, seq) in outcome.timers {
        start_timer(outcome.session_id.clone(), screen, timer, ms, seq);
    }
    for effect in outcome.effects {
        match effect {
            Effect::Redraw(index) => {
                if let Some(view) = outcome.views.get(index) {
                    view.setNeedsDisplay(true);
                }
            }
            Effect::RedrawAll => outcome
                .views
                .iter()
                .for_each(|view| view.setNeedsDisplay(true)),
            Effect::SetCursor(kind) => cursor::set(kind),
            // 按下后拖出窗口，AppKit 本来就把拖动和松开继续发给按下的那个视图。
            Effect::CaptureMouse | Effect::ReleaseMouse | Effect::StartTimer { .. } => {}
            Effect::Commit { screen, rect } => commit::start(screen, rect),
            Effect::Cancel => commit::cancel(),
            Effect::CopyColor { screen, point } => copy_color(screen, point),
            Effect::SaveBrush(brush) => save_brush(brush),
        }
    }
}

/// 一次性定时器：到点时会话和代号都还对得上才交回引擎。
fn start_timer(session_id: String, screen: usize, timer: Timer, ms: u32, seq: u64) {
    let Ok(when) = DispatchTime::try_from(Duration::from_millis(u64::from(ms))) else {
        return;
    };
    let queued = DispatchQueue::main().after(when, move || {
        let current = with_ui(|ui| {
            ui.session_id == session_id && ui.timers.contains(&((screen, timer), seq))
        });
        if current == Some(true) {
            ui::dispatch(screen, Input::Timer(timer));
        }
    });
    if queued.is_err() {
        tracing::debug!("screenshot overlay timer not queued");
    }
}

/// 把放大镜对准的像素颜色（`#RRGGBB`）写进剪贴板。
fn copy_color(screen: usize, point: Point) {
    let Some(text) = ui::color_hex(screen, point) else {
        return;
    };
    if let Err(error) = clipboard::write_text(&text) {
        tracing::warn!(%error, "screenshot colour not copied");
    }
}

/// 最近一次点选笔触档的序号：只有序号还是最新的那个才写（同 Windows 版）。
static BRUSH_SEQ: AtomicU64 = AtomicU64::new(0);
/// “查序号 + 写库”整体互斥。
static BRUSH_WRITE: Mutex<()> = Mutex::new(());

/// 记住笔触档：写库放到阻塞线程池，不卡主线程；失败只影响下次的默认档，记一笔。
fn save_brush(brush: Brush) {
    let Some(user_root) = with_ui(|ui| ui.user_root.clone()) else {
        return;
    };
    let seq = BRUSH_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    crate::runtime::spawn_blocking(move || {
        let _guard = BRUSH_WRITE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if BRUSH_SEQ.load(Ordering::SeqCst) != seq {
            return;
        }
        if let Err(error) = settings::save_brush(&user_root, brush) {
            tracing::warn!(code = %error.code, "screenshot brush not saved");
        }
    });
}
