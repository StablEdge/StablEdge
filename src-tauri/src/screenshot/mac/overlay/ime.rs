//! 键盘与输入法（同 Windows 版的 `WM_KEYDOWN` + `WM_CHAR` + IMM 组字窗）。
//!
//! - 没在组字时，先按键交引擎（Esc、Enter、退格、⌘Z、C）；
//! - 正在打文字（`ime_screen` 是这块屏）时，再把事件交系统输入法：上屏的字经 `insertText` 一个个
//!   作为 [`Input::Char`] 交引擎；组字中的文字由我们在插入点处画（带下划线），候选窗摆在插入点；
//! - 组字中（有 marked text）按键只给输入法：Enter 是确认、Esc 是放弃、退格删拼音。

use objc2::runtime::AnyObject;
use objc2_app_kit::{NSEvent, NSEventModifierFlags};
use objc2_foundation::{
    NSAttributedString, NSNotFound, NSPoint, NSRange, NSRect, NSSize, NSString,
};

use super::input_map::key_input;
use super::ui::{self, with_ui};
use super::view::OverlayView;
use crate::screenshot::engine::input::Input;
use crate::screenshot::engine::scene;

fn command_held(event: &NSEvent) -> bool {
    event
        .modifierFlags()
        .contains(NSEventModifierFlags::Command)
}

/// 不计修饰键时这个键打出的第一个字。
fn typed(event: &NSEvent) -> Option<char> {
    event
        .charactersIgnoringModifiers()
        .and_then(|chars| chars.to_string().chars().next())
}

/// 这块屏正在打文字。
fn editing(view: &OverlayView) -> bool {
    let index = view.index();
    with_ui(|ui| ui.ime_screen == Some(index)).unwrap_or(false)
}

pub(super) fn key_down(view: &OverlayView, event: &NSEvent) {
    if !has_marked_text(view) {
        if let Some(input) = key_input(event.keyCode(), typed(event), command_held(event)) {
            ui::dispatch(view.index(), input);
        }
    }
    // 按键可能刚结束了打字（Enter 落定、Esc 放弃）：那就不再交输入法。
    if editing(view) {
        if let Some(context) = view.inputContext() {
            context.handleEvent(event);
        }
    }
}

/// ⌘ 组合键先于菜单到这里：⌘Z 撤销、⌘W 取消，其余交还系统。
pub(super) fn key_equivalent(view: &OverlayView, event: &NSEvent) -> bool {
    if !command_held(event) {
        return false;
    }
    let Some(input) = key_input(event.keyCode(), typed(event), true) else {
        return false;
    };
    ui::dispatch(view.index(), input);
    true
}

/// `insertText:` / `setMarkedText:` 给的是 NSString 或 NSAttributedString。
fn plain(string: &AnyObject) -> String {
    if let Some(attributed) = string.downcast_ref::<NSAttributedString>() {
        return attributed.string().to_string();
    }
    string
        .downcast_ref::<NSString>()
        .map(NSString::to_string)
        .unwrap_or_default()
}

fn set_marked(view: &OverlayView, text: String) {
    let index = view.index();
    with_ui(|ui| {
        if ui.ime_screen == Some(index) {
            ui.marked = text;
        }
    });
    view.setNeedsDisplay(true);
}

/// 上屏：一个字一条 [`Input::Char`]（和 `WM_CHAR` 一样，控制字符由文字框自己滤掉）。
fn commit_text(view: &OverlayView, text: &str) {
    set_marked(view, String::new());
    if !editing(view) {
        return;
    }
    for ch in text.chars() {
        ui::dispatch(view.index(), Input::Char(ch));
    }
}

pub(super) fn insert_text(view: &OverlayView, string: &AnyObject) {
    commit_text(view, &plain(string));
}

pub(super) fn set_marked_text(view: &OverlayView, string: &AnyObject) {
    set_marked(view, plain(string));
}

/// 输入法要求「把组字中的文字就这样上屏」。
pub(super) fn unmark_text(view: &OverlayView) {
    let index = view.index();
    let marked =
        with_ui(|ui| (ui.ime_screen == Some(index)).then(|| std::mem::take(&mut ui.marked)))
            .flatten()
            .unwrap_or_default();
    commit_text(view, &marked);
}

fn marked_len(view: &OverlayView) -> usize {
    let index = view.index();
    with_ui(|ui| (ui.ime_screen == Some(index)).then(|| ui.marked.encode_utf16().count()))
        .flatten()
        .unwrap_or(0)
}

pub(super) fn has_marked_text(view: &OverlayView) -> bool {
    marked_len(view) > 0
}

pub(super) fn marked_range(view: &OverlayView) -> NSRange {
    match marked_len(view) {
        0 => NSRange::new(NSNotFound as usize, 0),
        len => NSRange::new(0, len),
    }
}

/// 插入点在组字文字的末尾。
pub(super) fn selected_range(view: &OverlayView) -> NSRange {
    NSRange::new(marked_len(view), 0)
}

/// 组字文字起点处的插入点（屏幕坐标）：候选窗摆在它下面。
pub(super) fn caret_rect(view: &OverlayView) -> NSRect {
    let index = view.index();
    let caret = with_ui(|ui| scene::text_caret(&ui.stage, index, &ui.text)).flatten();
    let (Some(caret), Some(window)) = (caret, view.window()) else {
        return NSRect::ZERO;
    };
    let scale = f64::from(view.scale());
    let local = NSRect::new(
        NSPoint::new(
            f64::from(caret.x + caret.width) / scale,
            f64::from(caret.y) / scale,
        ),
        NSSize::new(
            f64::from(caret.width) / scale,
            f64::from(caret.height) / scale,
        ),
    );
    window.convertRectToScreen(view.convertRect_toView(local, None))
}
