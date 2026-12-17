//! 鼠标上报：只为了滚轮滚对话区。进全屏时开（[`enable`]），终端恢复的统一入口
//! `term::restore` 里关（[`disable`]）；正常退出、Ctrl+C、panic 都走那里。
//!
//! 开了以后终端里直接拖动就选不了文字，要按住 Shift 拖（Windows Terminal、VTE、Konsole、
//! xterm 都认）；进对话屏时提示一次，/help 里也有一行。
//!
//! 老式控制台（conhost，`console_kind` 判为 legacy）默认不开：crossterm 在 Windows 上开鼠标
//! 是把控制台输入模式整个设成 `ENABLE_MOUSE_INPUT | ENABLE_EXTENDED_FLAGS | ENABLE_WINDOW_INPUT`，
//! 这会关掉「快速编辑」，conhost 里不管按不按 Shift 都没法用鼠标选文字、复制，只能走窗口菜单的
//! 「标记」，复制体验退化太多。那里用 PgUp / Shift+↑↓ 翻。

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::{DisableMouseCapture, EnableMouseCapture, Event, MouseEventKind};
use crossterm::execute;

/// 关掉鼠标上报（写法同 `--no-wt`）。
pub const NO_MOUSE_ARG: &str = "--no-mouse";
/// 「按住 Shift 拖动可选择文字」：进对话屏时的一次性提示和 /help 里那一行共用这个键。
pub const SELECT_TEXT_KEY: &str = "tui:help.key.selectText";

/// 现在开着没有：只在开过时才关。crossterm 在 Windows 上关鼠标是把输入模式还原成开之前
/// 记下的那个（raw 模式下的值），已经退出 raw 模式后再关一次会把控制台又设回 raw。
static ON: AtomicBool = AtomicBool::new(false);

/// 要不要开：没加 `--no-mouse`、也不是老式控制台。
pub fn wanted(no_mouse: bool, legacy: bool) -> bool {
    !no_mouse && !legacy
}

/// 开鼠标上报（要在 raw 模式之后）；返回开成没有。
pub fn enable() -> bool {
    let on = execute!(io::stdout(), EnableMouseCapture).is_ok();
    ON.store(on, Ordering::SeqCst);
    on
}

/// 现在开着没有（开失败、没开、已关都是 false）。
pub fn is_on() -> bool {
    ON.load(Ordering::SeqCst)
}

/// 关鼠标上报（要在退出 raw 模式之前）。可以重复调用。
pub fn disable() {
    if ON.swap(false, Ordering::SeqCst) {
        let _ = execute!(io::stdout(), DisableMouseCapture);
    }
}

/// 用不上的鼠标事件（移动、点击、拖动、横向滚动）：读键盘的线程直接丢掉，
/// 不进主循环（每动一下都重画一帧太浪费），也不算「回车后紧跟着的输入」。
pub fn is_noise(event: &Event) -> bool {
    match event {
        Event::Mouse(mouse) => !matches!(
            mouse.kind,
            MouseEventKind::ScrollUp | MouseEventKind::ScrollDown
        ),
        _ => false,
    }
}

#[cfg(test)]
#[path = "mouse_tests.rs"]
mod tests;
