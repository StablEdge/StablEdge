//! 终端装卸（设计稿 §12.1 term/）：raw 模式、备用屏、粘贴、panic 时恢复；
//! 一条线程读键盘 / 粘贴 / 改窗口大小，送进主循环的通道。
//! 子模块：`console_kind` 判断是不是老式控制台，`wt_handoff` 双击时转到 Windows Terminal，
//! `mouse` 开关鼠标上报（滚轮），`vt` 识别 Linux 纯文字控制台并读字体覆盖，`from_gui` 图形版
//! 拉起时转到 WT 或新控制台，`wt_profile` 写 WT 标签页的 profile（logo、标题），`launch_log`
//! 记转交失败，`glyph_probe` 实测一个字形画几列。
//!
//! 窗口大小由这里统一取（[`window_size`]）：取失败或报出离谱的值时沿用上一次的；画布用固定
//! 视口（[`Viewport::Fixed`]），大小只在主循环收到 Resize 时按取到的值改（[`fit`]），
//! ratatui 画每一帧时不再自己去问终端，所以窗口拖动中途取尺寸出错也不会丢帧、更不会退出。
//! 改大小后的整屏清空重画走 [`force_full_redraw`]（由 `App::redraw_all` 请求）。

pub mod clipboard;
pub mod console_kind;
pub mod from_gui;
pub mod glyph_probe;
pub mod hyperlink;
mod launch_log;
pub mod mouse;
pub mod suspend;
pub mod vt;
#[cfg(target_os = "linux")]
mod vt_linux;
#[cfg(windows)]
mod win_probe;
pub mod wt_handoff;
pub mod wt_profile;

use std::io::{self, BufWriter, Stdout};
use std::sync::mpsc::Sender;
use std::time::Duration;

use crossterm::event::{
    self, DisableBracketedPaste, EnableBracketedPaste, Event, KeyCode, KeyEvent, KeyEventKind,
    KeyModifiers,
};
use crossterm::terminal::{self, ClearType, EnterAlternateScreen, LeaveAlternateScreen};
use crossterm::{cursor, execute, queue};
use ratatui::backend::{Backend, CrosstermBackend};
use ratatui::layout::{Rect, Size};
use ratatui::{Terminal, TerminalOptions, Viewport};

use crate::msg::Msg;

pub type Term = Terminal<CrosstermBackend<BufWriter<Stdout>>>;

/// 一帧攒够再写：ratatui 每帧结束会 flush，整帧一次写出去，老 conhost 上不会看到半帧。
/// 80x25 满屏带颜色大约 20KB，200 列大窗口也在这个量级内。
const FRAME_BUFFER_BYTES: usize = 64 * 1024;

/// 回车后面紧跟着还有输入：多半是粘贴进来的多行文字（Windows 控制台不报粘贴事件），当换行。
const PASTE_BURST: Duration = Duration::from_millis(2);
/// 启动时就取不到窗口大小：先按这个画，之后取到了再改。
pub const FALLBACK_SIZE: Size = Size::new(80, 24);
/// 宽或高超过这个数当成没取到（conhost 拖动中途偶尔报出缓冲区尺寸，高能到 9001）。
pub const MAX_SIDE: u16 = 1000;
/// 没有输入时每隔这么久看一眼窗口大小：conhost 不开窗口输入模式时改大小不报 Resize 事件。
const SIZE_POLL: Duration = Duration::from_millis(250);
/// 读输入连续失败这么多次才当成终端没了（拖动窗口时偶发的失败不算）。
const MAX_READ_ERRORS: u32 = 20;
const READ_RETRY: Duration = Duration::from_millis(50);

/// 进全屏；`with_mouse` 为 true 时开鼠标上报（见 [`mouse`]）。失败时已经做了的步骤会在
/// [`restore`] 里撤掉。
pub fn enter(with_mouse: bool) -> io::Result<Term> {
    install_panic_hook();
    screen_on(with_mouse)?;
    let writer = BufWriter::with_capacity(FRAME_BUFFER_BYTES, io::stdout());
    let size = window_size(FALLBACK_SIZE);
    Terminal::with_options(
        CrosstermBackend::new(writer),
        TerminalOptions {
            viewport: Viewport::Fixed(full(size)),
        },
    )
}

/// raw 模式、备用屏、粘贴模式、（要的话）鼠标上报：[`enter`] 和前台跑完子进程回来（[`suspend`]）共用。
/// 画布不动；回来后的整屏重画由调用方请求。
pub(crate) fn screen_on(with_mouse: bool) -> io::Result<()> {
    terminal::enable_raw_mode()?;
    let mut out = io::stdout();
    execute!(out, EnterAlternateScreen, cursor::Hide)?;
    // 老控制台不支持粘贴模式：忽略，回车照下面的粘贴判断处理。
    let _ = execute!(out, EnableBracketedPaste);
    // 开不成（终端不支持）就算了：滚轮不能用，键盘照样能翻。
    if with_mouse {
        mouse::enable();
    }
    Ok(())
}

/// 下一帧整屏清空再全部重画（Ctrl+L、切屏、关浮层、改窗口大小时调）。
///
/// 不用 `Terminal::clear`：它当场清屏并 flush，屏幕会先白一下再出下一帧。这里只把清屏
/// 排进缓冲，再把「上一帧」换成空缓冲，下一次 `draw` 和空屏比，把每个格子重写一遍，
/// 清屏和新画面一起写出去。清屏本身失败时退回 `Terminal::clear`。
pub fn force_full_redraw(term: &mut Term) {
    if queue!(term.backend_mut(), terminal::Clear(ClearType::All)).is_err() {
        let _ = term.clear();
        return;
    }
    // draw 结束时当前缓冲已经清空；再换一次，上一帧也成了空缓冲。
    term.swap_buffers();
}

/// 关鼠标上报、回到主屏、关 raw 模式。可以重复调用。
/// 鼠标要在关 raw 模式之前关（Windows 上关鼠标会把输入模式还原成开鼠标时的 raw 值）。
pub fn restore() {
    mouse::disable();
    let mut out = io::stdout();
    let _ = execute!(out, DisableBracketedPaste);
    let _ = execute!(out, LeaveAlternateScreen, cursor::Show);
    let _ = terminal::disable_raw_mode();
}

fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        restore();
        previous(info);
    }));
}

/// 从左上角铺满 `size` 的区域。
pub fn full(size: Size) -> Rect {
    Rect::new(0, 0, size.width, size.height)
}

/// 取到的窗口大小能不能用：取失败、宽或高超过 [`MAX_SIDE`] 时沿用 `last`。
/// 0 照收（窗口被拉到最小），界面会显示「窗口太小」。
pub fn sanitize(reported: io::Result<(u16, u16)>, last: Size) -> Size {
    match reported {
        Ok((w, h)) if w <= MAX_SIDE && h <= MAX_SIDE => Size::new(w, h),
        _ => last,
    }
}

/// 现在的窗口大小；取不到就用 `last`。只用窗口区域（`terminal::size`），不用 Resize 事件里带的
/// 数：crossterm 在 Windows 上报的是缓冲区尺寸再加 1，比实际能画的大。
pub fn window_size(last: Size) -> Size {
    sanitize(terminal::size(), last)
}

/// 把画布（两份缓冲和视口）改成 `size`。只管大小；整屏清空重画由调用方另行请求
/// （`App::on_resize` → `App::redraw_all` → [`force_full_redraw`]）：尺寸没变也照样整屏重来，
/// conhost 改大小时会把屏上的字重排，旧画面不可信。
pub fn fit<B: Backend>(term: &mut Terminal<B>, size: Size) -> Result<(), B::Error> {
    term.resize(full(size))
}

fn is_release(event: &Event) -> bool {
    matches!(event, Event::Key(key) if key.kind == KeyEventKind::Release)
}

/// 回车之后 [`PASTE_BURST`] 内来的第一个「按下」事件（松开的跳过）；没有就 `None`。
fn next_press_soon() -> Option<Event> {
    while event::poll(PASTE_BURST).unwrap_or(false) {
        match event::read() {
            // 鼠标事件不算「回车后紧跟着的输入」，否则回车时碰一下滚轮就被当成粘贴换行。
            Ok(e) if is_release(&e) || matches!(e, Event::Mouse(_)) => continue,
            Ok(e) => return Some(e),
            Err(_) => return None,
        }
    }
    None
}

/// 下一条输入。[`SIZE_POLL`] 内没有输入时看一眼窗口大小，变了就自己报一个 Resize
/// （主循环收到 Resize 会重新取大小，不用事件里带的数）。`Ok(None)` 是什么都没发生。
fn next_input(size: &mut Size) -> io::Result<Option<Event>> {
    if event::poll(SIZE_POLL)? {
        let event = event::read()?;
        if matches!(event, Event::Resize(..)) {
            *size = window_size(*size);
        }
        return Ok(Some(event));
    }
    let now = window_size(*size);
    if now == *size {
        return Ok(None);
    }
    *size = now;
    Ok(Some(Event::Resize(now.width, now.height)))
}

/// 读键盘的线程：只送按下（和长按重复），松开不送；窗口大小变了送 Resize。
pub fn spawn_input(tx: Sender<Msg>) {
    std::thread::spawn(move || {
        let mut pending: Option<Event> = None;
        let mut size = window_size(FALLBACK_SIZE);
        let mut errors = 0;
        loop {
            // 前台在跑子进程（外部编辑器、终端类登录，见 `suspend::foreground`）：这一圈不读，按键留给它。
            // 手上还压着一个按键时先把它送出去再停（它是停读之前按的）。
            if pending.is_none() && suspend::parked() {
                continue;
            }
            let event = match pending.take() {
                Some(e) => e,
                None => match next_input(&mut size) {
                    Ok(Some(e)) => {
                        errors = 0;
                        e
                    }
                    Ok(None) => {
                        errors = 0;
                        continue;
                    }
                    Err(_) => {
                        errors += 1;
                        if errors >= MAX_READ_ERRORS {
                            let _ = tx.send(Msg::Disconnected);
                            return;
                        }
                        std::thread::sleep(READ_RETRY);
                        continue;
                    }
                },
            };
            let event = match event {
                e if is_release(&e) || mouse::is_noise(&e) => continue,
                Event::Key(key) if key.code == KeyCode::Enter && key.modifiers.is_empty() => {
                    // 回车后紧跟着别的按键：多半是粘贴的多行文字，当换行；那个按键留到下一圈。
                    pending = next_press_soon();
                    Event::Key(if pending.is_some() {
                        newline_key()
                    } else {
                        key
                    })
                }
                other => other,
            };
            if tx.send(Msg::Input(event)).is_err() {
                return;
            }
        }
    });
}

/// 输入框里「换行」那个键（`Ctrl+J`）。
pub fn newline_key() -> KeyEvent {
    KeyEvent::new(KeyCode::Char('j'), KeyModifiers::CONTROL)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::backend::TestBackend;

    const LAST: Size = Size::new(100, 30);

    #[test]
    fn failed_or_absurd_sizes_keep_the_last_one() {
        let failed = Err(io::Error::other("console busy"));
        assert_eq!(sanitize(failed, LAST), LAST);
        assert_eq!(sanitize(Ok((120, 9001)), LAST), LAST);
        assert_eq!(sanitize(Ok((u16::MAX, 40)), LAST), LAST);
        assert_eq!(
            sanitize(Ok((MAX_SIDE, MAX_SIDE)), LAST),
            Size::new(MAX_SIDE, MAX_SIDE)
        );
    }

    #[test]
    fn zero_and_tiny_sizes_are_taken_as_is() {
        assert_eq!(sanitize(Ok((0, 0)), LAST), Size::new(0, 0));
        assert_eq!(sanitize(Ok((1, 1)), LAST), Size::new(1, 1));
        assert_eq!(sanitize(Ok((132, 43)), LAST), Size::new(132, 43));
    }

    #[test]
    fn fit_resizes_the_fixed_viewport() {
        let start = Size::new(80, 24);
        let options = TerminalOptions {
            viewport: Viewport::Fixed(full(start)),
        };
        let mut term = Terminal::with_options(TestBackend::new(80, 24), options).unwrap();
        for size in [Size::new(20, 5), Size::new(0, 0), Size::new(200, 60)] {
            term.backend_mut().resize(size.width, size.height);
            fit(&mut term, size).unwrap();
            assert_eq!(term.get_frame().area(), full(size));
        }
    }
}
