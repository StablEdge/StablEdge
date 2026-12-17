//! 执行状态机给出的副作用（都在放开 UI 状态的借用之后执行：系统调用可能同步重入窗口过程）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture};

use super::{clipboard, commit, ui, window};
use crate::screenshot::engine::geometry::Point;
use crate::screenshot::engine::state::Effect;
use crate::screenshot::engine::tools::Brush;
use crate::screenshot::win::settings;

/// `hwnd` 是收到这条输入的窗口（捕获鼠标用），`windows` 是各屏窗口（按屏号）。
pub(super) fn apply(hwnd: HWND, windows: &[HWND], effects: Vec<Effect>) {
    for effect in effects {
        match effect {
            Effect::Redraw(index) => {
                if let Some(&target) = windows.get(index) {
                    window::invalidate(target);
                }
            }
            Effect::RedrawAll => windows.iter().copied().for_each(window::invalidate),
            Effect::SetCursor(kind) => window::set_cursor(kind),
            Effect::CaptureMouse => {
                // SAFETY: hwnd 是本线程收到按下消息的覆盖窗口。返回的是之前的捕获窗口，不用。
                unsafe { SetCapture(hwnd) };
            }
            Effect::ReleaseMouse => {
                // SAFETY: 放开本线程的鼠标捕获；本来就没捕获时系统报失败，无副作用。
                let _ = unsafe { ReleaseCapture() };
            }
            Effect::Commit { screen, rect } => commit::start(screen, rect),
            Effect::Cancel => commit::cancel(),
            Effect::CopyColor { screen, point } => copy_color(windows, screen, point),
            Effect::SaveBrush(brush) => save_brush(brush),
            Effect::StartTimer { screen, timer, ms } => {
                if let Some(&target) = windows.get(screen) {
                    window::start_timer(target, timer, ms);
                }
            }
        }
    }
}

/// 把放大镜对准的像素颜色（`#RRGGBB`）写进剪贴板。
fn copy_color(windows: &[HWND], screen: usize, point: Point) {
    let (Some(text), Some(&owner)) = (ui::color_hex(screen, point), windows.get(screen)) else {
        return;
    };
    if let Err(error) = clipboard::write_text(owner, &text) {
        tracing::warn!(%error, "screenshot colour not copied");
    }
}

/// 最近一次点选笔触档的序号。线程池里的写库任务先后不保证：只有序号还是最新的那个才写，
/// 连着快点两档时库里留下的一定是后点的。
static BRUSH_SEQ: AtomicU64 = AtomicU64::new(0);
/// “查序号 + 写库”整体互斥，免得旧任务查完序号、新任务写完之后旧任务再盖回去。
static BRUSH_WRITE: Mutex<()> = Mutex::new(());

/// 记住笔触档：写库放到阻塞线程池，不卡 UI 线程；失败只影响下次的默认档，记一笔。
fn save_brush(brush: Brush) {
    let Some(user_root) = ui::user_root() else {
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
