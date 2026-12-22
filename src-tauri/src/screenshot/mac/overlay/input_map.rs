//! 系统事件 → 引擎输入（纯函数，便于单测）。视图见 `view.rs`。
//!
//! 按键对齐 Windows 版：Esc、Enter（含小键盘 Enter）、⌘Z 撤销（Windows 是 Ctrl+Z）、
//! 不带 ⌘ 的 C 复制颜色（⌘C 留着不占）、退格；⌘W 关窗 = 整次取消（Windows 是 Alt+F4）。
//! 字母先按当前键盘布局认（和 Windows 的虚拟键码一样跟布局走），认不出（非拉丁布局）再按键位。

use crate::screenshot::engine::geometry::Point;
use crate::screenshot::engine::input::{Input, Key};

/// `kVK_*` 键位码（Carbon `Events.h`）。
const KEY_ESCAPE: u16 = 0x35;
const KEY_RETURN: u16 = 0x24;
const KEY_KEYPAD_ENTER: u16 = 0x4C;
const KEY_DELETE: u16 = 0x33;
const KEY_ANSI_Z: u16 = 0x06;
const KEY_ANSI_C: u16 = 0x08;
const KEY_ANSI_W: u16 = 0x0D;

/// 一次按键里覆盖层关心的那个字母（小写）。
fn letter_of(key_code: u16, typed: Option<char>) -> Option<char> {
    if let Some(ch) = typed.filter(char::is_ascii_alphabetic) {
        return Some(ch.to_ascii_lowercase());
    }
    match key_code {
        KEY_ANSI_Z => Some('z'),
        KEY_ANSI_C => Some('c'),
        KEY_ANSI_W => Some('w'),
        _ => None,
    }
}

/// 按键 → 引擎输入。`typed` 是不计修饰键时这个键打出的第一个字，`command` 是 ⌘ 是否按着。
pub(super) fn key_input(key_code: u16, typed: Option<char>, command: bool) -> Option<Input> {
    let key = match key_code {
        KEY_ESCAPE => Key::Escape,
        KEY_RETURN | KEY_KEYPAD_ENTER => Key::Enter,
        KEY_DELETE => Key::Backspace,
        _ => match (letter_of(key_code, typed)?, command) {
            ('z', true) => Key::Undo,
            ('c', false) => Key::CopyColor,
            ('w', true) => return Some(Input::Close),
            _ => return None,
        },
    };
    Some(Input::Key(key))
}

/// 视图坐标（点，y 向下）→ 本屏物理像素。按下拖出窗口时会是负数或超出屏宽，照样交给引擎夹。
pub(super) fn point_of(x: f64, y: f64, scale: f32) -> Point {
    let scale = f64::from(scale);
    Point {
        x: (x * scale).floor() as i32,
        y: (y * scale).floor() as i32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_keys_become_input() {
        assert_eq!(
            key_input(KEY_ESCAPE, None, false),
            Some(Input::Key(Key::Escape))
        );
        assert_eq!(
            key_input(KEY_RETURN, Some('\r'), false),
            Some(Input::Key(Key::Enter))
        );
        assert_eq!(
            key_input(KEY_KEYPAD_ENTER, None, false),
            Some(Input::Key(Key::Enter))
        );
        assert_eq!(
            key_input(KEY_DELETE, None, false),
            Some(Input::Key(Key::Backspace))
        );
        assert_eq!(key_input(0x00, Some('a'), false), None);
    }

    #[test]
    fn command_z_undoes_and_plain_c_copies_the_colour() {
        assert_eq!(
            key_input(KEY_ANSI_Z, Some('z'), true),
            Some(Input::Key(Key::Undo))
        );
        assert_eq!(key_input(KEY_ANSI_Z, Some('z'), false), None);
        assert_eq!(
            key_input(KEY_ANSI_C, Some('c'), false),
            Some(Input::Key(Key::CopyColor))
        );
        assert_eq!(
            key_input(KEY_ANSI_C, Some('C'), false),
            Some(Input::Key(Key::CopyColor))
        );
        assert_eq!(key_input(KEY_ANSI_C, Some('c'), true), None);
        assert_eq!(key_input(KEY_ANSI_W, Some('w'), true), Some(Input::Close));
        assert_eq!(key_input(KEY_ANSI_W, Some('w'), false), None);
    }

    #[test]
    fn letters_follow_the_layout_and_fall_back_to_key_positions() {
        // Dvorak：ANSI 的 J 键位打出 c。
        assert_eq!(
            key_input(0x26, Some('c'), false),
            Some(Input::Key(Key::CopyColor))
        );
        // 俄文布局：键位 C 打出 с（西里尔字母），按键位认。
        assert_eq!(
            key_input(KEY_ANSI_C, Some('с'), false),
            Some(Input::Key(Key::CopyColor))
        );
    }

    #[test]
    fn view_points_become_physical_pixels() {
        assert_eq!(point_of(10.25, 3.75, 2.0), Point { x: 20, y: 7 });
        assert_eq!(point_of(-0.5, 0.0, 2.0), Point { x: -1, y: 0 });
    }
}
