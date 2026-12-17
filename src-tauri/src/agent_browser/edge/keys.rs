//! press_key 的按键表：键名 → CDP 命令序列（纯函数，无 IO，agent 标签与用户标签共用）。
//!
//! - 命名键（Enter、Tab、方向键……）：没有 `text` 的发 `rawKeyDown`（方向键、Delete 等
//!   编辑命令要靠它才生效），带 `text` 的（Enter、Space）发 `keyDown`；
//! - 单个可打印 ASCII 字符：按美式键盘给 `code`（`KeyX` / `Digit1` / `Semicolon`…）与
//!   Windows 虚拟键码，需要 Shift 的字符（大写字母、`!`、`:` 等）带 Shift 修饰位，
//!   `keyDown` 带 `text` / `unmodifiedText`；
//! - 单个非 ASCII 字符（中文等）：没有对应物理键，走 `Input.insertText`；
//! - 每个按键事件都以 `keyUp` 收尾；不认识的键名返回 [`UnsupportedKey`]，
//!   绝不发键码为 0 的事件。

use super::codes::{KEY_UNSUPPORTED_TEMPLATE, PLACEHOLDER_KEY};
use serde_json::{json, Value};

/// 不认识的键名的错误码（定义在 `edge/codes.rs`，这里转出给用户标签用）。
pub use super::codes::BROWSER_KEY_UNSUPPORTED;

/// CDP 方法名。
pub const CDP_DISPATCH_KEY_EVENT: &str = "Input.dispatchKeyEvent";
pub const CDP_INSERT_TEXT: &str = "Input.insertText";

/// `Input.dispatchKeyEvent` 的事件类型。
pub const EVENT_KEY_DOWN: &str = "keyDown";
pub const EVENT_RAW_KEY_DOWN: &str = "rawKeyDown";
pub const EVENT_KEY_UP: &str = "keyUp";

/// CDP 修饰位（Alt=1, Ctrl=2, Meta=4, Shift=8）。
pub const MODIFIERS_NONE: u32 = 0;
pub const MODIFIER_SHIFT: u32 = 8;

/// Windows 虚拟键码（`WinUser.h`）。字母、数字键的虚拟键码等于对应大写字母 / 数字的 ASCII 码。
pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_SPACE: u32 = 0x20;
pub const VK_PRIOR: u32 = 0x21;
pub const VK_NEXT: u32 = 0x22;
pub const VK_END: u32 = 0x23;
pub const VK_HOME: u32 = 0x24;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_OEM_1: u32 = 0xBA;
pub const VK_OEM_PLUS: u32 = 0xBB;
pub const VK_OEM_COMMA: u32 = 0xBC;
pub const VK_OEM_MINUS: u32 = 0xBD;
pub const VK_OEM_PERIOD: u32 = 0xBE;
pub const VK_OEM_2: u32 = 0xBF;
pub const VK_OEM_3: u32 = 0xC0;
pub const VK_OEM_4: u32 = 0xDB;
pub const VK_OEM_5: u32 = 0xDC;
pub const VK_OEM_6: u32 = 0xDD;
pub const VK_OEM_7: u32 = 0xDE;

/// 字母 / 数字键的 `code` 前缀（`KeyA`、`Digit1`）。
pub const CODE_LETTER_PREFIX: &str = "Key";
pub const CODE_DIGIT_PREFIX: &str = "Digit";
/// Enter 的 `text`：Chromium 要它才会触发表单隐式提交。
pub const TEXT_ENTER: &str = "\r";
/// 空格键的 DOM `key` 与 `text`。
pub const TEXT_SPACE: &str = " ";
const SPACE_CHAR: char = ' ';

/// 一个命名键：可接受的键名（ASCII 不区分大小写）、DOM `key`、`code`、虚拟键码、`text`。
struct NamedKey {
    names: &'static [&'static str],
    key: &'static str,
    code: &'static str,
    vk: u32,
    text: Option<&'static str>,
}

/// 一行一个键便于对照，不让 rustfmt 把每条拆成多行。
#[rustfmt::skip]
const NAMED_KEYS: &[NamedKey] = &[
    NamedKey { names: &["Enter", "Return"], key: "Enter", code: "Enter", vk: VK_RETURN, text: Some(TEXT_ENTER) },
    NamedKey { names: &["Tab"], key: "Tab", code: "Tab", vk: VK_TAB, text: None },
    NamedKey { names: &["Escape", "Esc"], key: "Escape", code: "Escape", vk: VK_ESCAPE, text: None },
    NamedKey { names: &["Backspace"], key: "Backspace", code: "Backspace", vk: VK_BACK, text: None },
    NamedKey { names: &["Delete", "Del"], key: "Delete", code: "Delete", vk: VK_DELETE, text: None },
    NamedKey { names: &["ArrowLeft", "Left"], key: "ArrowLeft", code: "ArrowLeft", vk: VK_LEFT, text: None },
    NamedKey { names: &["ArrowUp", "Up"], key: "ArrowUp", code: "ArrowUp", vk: VK_UP, text: None },
    NamedKey { names: &["ArrowRight", "Right"], key: "ArrowRight", code: "ArrowRight", vk: VK_RIGHT, text: None },
    NamedKey { names: &["ArrowDown", "Down"], key: "ArrowDown", code: "ArrowDown", vk: VK_DOWN, text: None },
    NamedKey { names: &["Home"], key: "Home", code: "Home", vk: VK_HOME, text: None },
    NamedKey { names: &["End"], key: "End", code: "End", vk: VK_END, text: None },
    NamedKey { names: &["PageUp"], key: "PageUp", code: "PageUp", vk: VK_PRIOR, text: None },
    NamedKey { names: &["PageDown"], key: "PageDown", code: "PageDown", vk: VK_NEXT, text: None },
    NamedKey { names: &["Space", "Spacebar"], key: TEXT_SPACE, code: "Space", vk: VK_SPACE, text: Some(TEXT_SPACE) },
];

/// 美式键盘上字母、数字以外的可打印 ASCII 字符：所在物理键的 `code`、虚拟键码、是否要 Shift。
struct SymbolKey {
    ch: char,
    code: &'static str,
    vk: u32,
    shift: bool,
}

/// [`SymbolKey::shift`] 的两种取值，表里按名字读。
const SHIFTED: bool = true;
const UNSHIFTED: bool = false;

const fn sym(ch: char, code: &'static str, vk: u32, shift: bool) -> SymbolKey {
    SymbolKey {
        ch,
        code,
        vk,
        shift,
    }
}

/// 数字键的虚拟键码（等于该数字的 ASCII 码）。
const fn vk_digit(digit: char) -> u32 {
    digit as u32
}

const SYMBOL_KEYS: &[SymbolKey] = &[
    sym(SPACE_CHAR, "Space", VK_SPACE, UNSHIFTED),
    sym(')', "Digit0", vk_digit('0'), SHIFTED),
    sym('!', "Digit1", vk_digit('1'), SHIFTED),
    sym('@', "Digit2", vk_digit('2'), SHIFTED),
    sym('#', "Digit3", vk_digit('3'), SHIFTED),
    sym('$', "Digit4", vk_digit('4'), SHIFTED),
    sym('%', "Digit5", vk_digit('5'), SHIFTED),
    sym('^', "Digit6", vk_digit('6'), SHIFTED),
    sym('&', "Digit7", vk_digit('7'), SHIFTED),
    sym('*', "Digit8", vk_digit('8'), SHIFTED),
    sym('(', "Digit9", vk_digit('9'), SHIFTED),
    sym(';', "Semicolon", VK_OEM_1, UNSHIFTED),
    sym(':', "Semicolon", VK_OEM_1, SHIFTED),
    sym('=', "Equal", VK_OEM_PLUS, UNSHIFTED),
    sym('+', "Equal", VK_OEM_PLUS, SHIFTED),
    sym(',', "Comma", VK_OEM_COMMA, UNSHIFTED),
    sym('<', "Comma", VK_OEM_COMMA, SHIFTED),
    sym('-', "Minus", VK_OEM_MINUS, UNSHIFTED),
    sym('_', "Minus", VK_OEM_MINUS, SHIFTED),
    sym('.', "Period", VK_OEM_PERIOD, UNSHIFTED),
    sym('>', "Period", VK_OEM_PERIOD, SHIFTED),
    sym('/', "Slash", VK_OEM_2, UNSHIFTED),
    sym('?', "Slash", VK_OEM_2, SHIFTED),
    sym('`', "Backquote", VK_OEM_3, UNSHIFTED),
    sym('~', "Backquote", VK_OEM_3, SHIFTED),
    sym('[', "BracketLeft", VK_OEM_4, UNSHIFTED),
    sym('{', "BracketLeft", VK_OEM_4, SHIFTED),
    sym('\\', "Backslash", VK_OEM_5, UNSHIFTED),
    sym('|', "Backslash", VK_OEM_5, SHIFTED),
    sym(']', "BracketRight", VK_OEM_6, UNSHIFTED),
    sym('}', "BracketRight", VK_OEM_6, SHIFTED),
    sym('\'', "Quote", VK_OEM_7, UNSHIFTED),
    sym('"', "Quote", VK_OEM_7, SHIFTED),
];

/// 一条要按顺序发出的 CDP 命令。
#[derive(Debug, Clone, PartialEq)]
pub struct KeyCommand {
    pub method: &'static str,
    pub params: Value,
}

/// 键名不在按键表里，也不是单个可输入字符。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsupportedKey(pub String);

impl UnsupportedKey {
    /// 给模型看的说明句（不带码；调用方按各自格式加 `BROWSER_KEY_UNSUPPORTED`）。
    pub fn sentence(&self) -> String {
        KEY_UNSUPPORTED_TEMPLATE.replace(PLACEHOLDER_KEY, &format!("{:?}", self.0))
    }
}

/// 一次物理按键：DOM `key`、`code`、虚拟键码、`text`、修饰位。
struct KeyStroke {
    key: String,
    code: String,
    vk: u32,
    text: Option<String>,
    modifiers: u32,
}

impl KeyStroke {
    fn base(&self, event: &str) -> Value {
        json!({
            "type": event,
            "key": self.key,
            "code": self.code,
            "windowsVirtualKeyCode": self.vk,
            "nativeVirtualKeyCode": self.vk,
            "modifiers": self.modifiers,
        })
    }

    fn commands(&self) -> Vec<KeyCommand> {
        let down = match &self.text {
            Some(text) => {
                let mut v = self.base(EVENT_KEY_DOWN);
                v["text"] = json!(text);
                v["unmodifiedText"] = json!(text);
                v
            }
            None => self.base(EVENT_RAW_KEY_DOWN),
        };
        let up = self.base(EVENT_KEY_UP);
        [down, up]
            .into_iter()
            .map(|params| KeyCommand {
                method: CDP_DISPATCH_KEY_EVENT,
                params,
            })
            .collect()
    }
}

fn named_stroke(key: &str) -> Option<KeyStroke> {
    let wanted = key.trim();
    NAMED_KEYS
        .iter()
        .find(|k| k.names.iter().any(|n| n.eq_ignore_ascii_case(wanted)))
        .map(|k| KeyStroke {
            key: k.key.to_string(),
            code: k.code.to_string(),
            vk: k.vk,
            text: k.text.map(str::to_string),
            modifiers: MODIFIERS_NONE,
        })
}

/// 单个可打印 ASCII 字符在美式键盘上的按键。
fn ascii_stroke(ch: char) -> Option<KeyStroke> {
    let upper = ch.to_ascii_uppercase();
    let (code, vk, shift) = if ch.is_ascii_alphabetic() {
        let code = format!("{CODE_LETTER_PREFIX}{upper}");
        (code, u32::from(upper), ch.is_ascii_uppercase())
    } else if ch.is_ascii_digit() {
        (format!("{CODE_DIGIT_PREFIX}{ch}"), vk_digit(ch), UNSHIFTED)
    } else {
        let symbol = SYMBOL_KEYS.iter().find(|s| s.ch == ch)?;
        (symbol.code.to_string(), symbol.vk, symbol.shift)
    };
    Some(KeyStroke {
        key: ch.to_string(),
        code,
        vk,
        text: Some(ch.to_string()),
        modifiers: if shift {
            MODIFIER_SHIFT
        } else {
            MODIFIERS_NONE
        },
    })
}

/// 键名 → 要按顺序发出的 CDP 命令。单个字符优先按字符处理（`"a"` 与 `"A"` 区分大小写），
/// 多字符键名查命名键表（不区分大小写）。
pub fn key_commands(key: &str) -> Result<Vec<KeyCommand>, UnsupportedKey> {
    let unsupported = || UnsupportedKey(key.to_string());
    let mut chars = key.chars();
    if let (Some(ch), None) = (chars.next(), chars.next()) {
        if ch.is_ascii_graphic() || ch == SPACE_CHAR {
            return ascii_stroke(ch)
                .map(|s| s.commands())
                .ok_or_else(unsupported);
        }
        if !ch.is_ascii() && !ch.is_control() {
            return Ok(vec![KeyCommand {
                method: CDP_INSERT_TEXT,
                params: json!({ "text": ch.to_string() }),
            }]);
        }
        return Err(unsupported());
    }
    named_stroke(key)
        .map(|s| s.commands())
        .ok_or_else(unsupported)
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
