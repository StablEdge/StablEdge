//! 系统消息 → 引擎输入（纯函数，便于单测）。窗口过程见 `window.rs`。

use std::cell::Cell;

use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_BACK, VK_C, VK_ESCAPE, VK_RETURN, VK_Z};
use windows::Win32::UI::WindowsAndMessaging::{
    WM_KEYDOWN, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONDOWN,
    WM_RBUTTONUP,
};

use super::constants::{TIMER_ID_COPIED_FLASH, TIMER_ID_TOOLTIP, WORD_BITS, WORD_MASK};
use crate::screenshot::engine::geometry::Point;
use crate::screenshot::engine::input::{Button, Input, Key, Timer};

/// `lParam` 里的客户区坐标（有符号：捕获鼠标后拖出窗口会是负数）。
pub(super) fn point_of(lparam: LPARAM) -> Point {
    let low = |value: isize| i32::from((value & WORD_MASK) as u16 as i16);
    Point {
        x: low(lparam.0),
        y: low(lparam.0 >> WORD_BITS),
    }
}

/// 按键 → 引擎按键。`ctrl` 是按下时 Ctrl 是否按着：Ctrl+Z 撤销；C 只在没按 Ctrl 时算复制颜色
/// （Ctrl+C 留着不占）。
fn key_of(vk: u16, ctrl: bool) -> Option<Key> {
    match vk {
        _ if vk == VK_ESCAPE.0 => Some(Key::Escape),
        _ if vk == VK_RETURN.0 => Some(Key::Enter),
        _ if vk == VK_Z.0 && ctrl => Some(Key::Undo),
        _ if vk == VK_C.0 && !ctrl => Some(Key::CopyColor),
        _ if vk == VK_BACK.0 => Some(Key::Backspace),
        _ => None,
    }
}

thread_local! {
    /// `WM_CHAR` 一次只送一个 UTF-16 单元：表情等基本平面外的字分两条送，前半先存在这里。
    static PENDING_SURROGATE: Cell<Option<u16>> = const { Cell::new(None) };
}

/// `WM_CHAR` 的一个 UTF-16 单元 → 字；代理对的前半返回 `None`，等后半到了再拼成一个字。
/// 控制字符照样返回，由文字框自己滤掉。
pub(super) fn char_of(unit: u16) -> Option<char> {
    PENDING_SURROGATE.with(|pending| join_utf16(unit, pending))
}

fn join_utf16(unit: u16, pending: &Cell<Option<u16>>) -> Option<char> {
    if let Some(Ok(ch)) = char::decode_utf16([unit]).next() {
        pending.set(None);
        return Some(ch);
    }
    // 代理单元：和存着的前半拼得成就是一个字，拼不成就把它当新的前半存起来。
    if let Some(high) = pending.take() {
        if let Some(Ok(ch)) = char::decode_utf16([high, unit]).next() {
            return Some(ch);
        }
    }
    pending.set(Some(unit));
    None
}

/// 系统消息 → 引擎输入；不是覆盖层关心的消息返回 `None`。
pub(super) fn input_of(message: u32, wparam: WPARAM, lparam: LPARAM, ctrl: bool) -> Option<Input> {
    let point = point_of(lparam);
    let input = match message {
        WM_LBUTTONDOWN => Input::PointerDown {
            point,
            button: Button::Left,
        },
        WM_RBUTTONDOWN => Input::PointerDown {
            point,
            button: Button::Right,
        },
        WM_MOUSEMOVE => Input::PointerMove { point },
        WM_LBUTTONUP => Input::PointerUp {
            point,
            button: Button::Left,
        },
        WM_RBUTTONUP => Input::PointerUp {
            point,
            button: Button::Right,
        },
        WM_LBUTTONDBLCLK => Input::DoubleClick { point },
        WM_KEYDOWN => Input::Key(key_of(u16::try_from(wparam.0).ok()?, ctrl)?),
        _ => return None,
    };
    Some(input)
}

/// 引擎定时器 ↔ `SetTimer` 编号。
pub(super) fn timer_id(timer: Timer) -> usize {
    match timer {
        Timer::Tooltip => TIMER_ID_TOOLTIP,
        Timer::CopiedFlash => TIMER_ID_COPIED_FLASH,
    }
}

pub(super) fn timer_of(id: usize) -> Option<Timer> {
    match id {
        TIMER_ID_TOOLTIP => Some(Timer::Tooltip),
        TIMER_ID_COPIED_FLASH => Some(Timer::CopiedFlash),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lparam(x: i16, y: i16) -> LPARAM {
        LPARAM(((y as u16 as isize) << WORD_BITS) | x as u16 as isize)
    }

    fn key(vk: u16, ctrl: bool) -> Option<Input> {
        input_of(WM_KEYDOWN, WPARAM(usize::from(vk)), LPARAM(0), ctrl)
    }

    #[test]
    fn mouse_coordinates_keep_their_sign() {
        assert_eq!(point_of(lparam(-5, 7)), Point { x: -5, y: 7 });
        assert_eq!(point_of(lparam(1919, -1)), Point { x: 1919, y: -1 });
    }

    #[test]
    fn only_overlay_keys_become_input() {
        assert_eq!(key(VK_ESCAPE.0, false), Some(Input::Key(Key::Escape)));
        assert_eq!(key(VK_RETURN.0, false), Some(Input::Key(Key::Enter)));
        assert_eq!(key(b'A'.into(), false), None);
    }

    #[test]
    fn ctrl_z_undoes_and_plain_c_copies_the_colour() {
        assert_eq!(key(VK_Z.0, true), Some(Input::Key(Key::Undo)));
        assert_eq!(key(VK_Z.0, false), None);
        assert_eq!(key(VK_C.0, false), Some(Input::Key(Key::CopyColor)));
        assert_eq!(key(VK_C.0, true), None);
        assert_eq!(key(VK_BACK.0, false), Some(Input::Key(Key::Backspace)));
    }

    #[test]
    fn utf16_units_are_joined_into_chars() {
        let pending = Cell::new(None);
        assert_eq!(join_utf16(u16::from(b'a'), &pending), Some('a'));
        let mut units = [0_u16; 2];
        let emoji = '\u{1F600}';
        emoji.encode_utf16(&mut units);
        assert_eq!(join_utf16(units[0], &pending), None);
        assert_eq!(join_utf16(units[1], &pending), Some(emoji));
        // 前半后面跟的不是后半：丢掉前半，普通字照常送。
        assert_eq!(join_utf16(units[0], &pending), None);
        assert_eq!(join_utf16(u16::from(b'b'), &pending), Some('b'));
        assert_eq!(pending.get(), None);
    }

    #[test]
    fn timers_round_trip_through_their_ids() {
        for timer in [Timer::Tooltip, Timer::CopiedFlash] {
            assert_eq!(timer_of(timer_id(timer)), Some(timer));
        }
        assert_eq!(timer_of(0), None);
    }
}
