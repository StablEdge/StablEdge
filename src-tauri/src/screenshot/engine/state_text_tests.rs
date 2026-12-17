//! 文字工具的状态机用例（移植 `OverlayStage.test.tsx` 里文字输入的交互：点一下开框、Enter / 点别处
//! 落定、Esc 放弃、换颜色跟着变、换工具先落定、完成时算上还在输入的文字）。

use super::tests::{down, p, selected, up};
use super::tools_tests::click;
use super::*;
use crate::screenshot::engine::annotation::Annotation;
use crate::screenshot::engine::input::Key;
use crate::screenshot::engine::tools::text_font_px;

/// 文字框开在这里（选区 100,100 200×100 里面）。
const AT: Point = Point { x: 150, y: 150 };

/// 选好区、拿起文字工具、在 [`AT`] 点一下，再打 `value`。
fn typing(value: &str) -> Stage {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Text));
    stage.handle(0, down(AT));
    stage.handle(0, up(AT));
    for ch in value.chars() {
        stage.handle(0, Input::Char(ch));
    }
    stage
}

fn value(stage: &Stage) -> Option<String> {
    stage.text_on(0).map(|draft| draft.value.clone())
}

fn texts(stage: &Stage) -> Vec<Annotation> {
    stage
        .annotations()
        .visible()
        .filter(|annotation| matches!(annotation, Annotation::Text { .. }))
        .cloned()
        .collect()
}

#[test]
fn a_click_opens_a_text_box_where_typing_goes() {
    let mut stage = typing("");
    let draft = stage.text_on(0).expect("text box opened");
    assert_eq!(draft.at, AT);
    assert_eq!(draft.font_px, text_font_px(1.5));
    assert_eq!(draft.ink, Ink::default());
    assert_eq!(stage.editing_on(), Some(0));
    assert_eq!(stage.handle(0, Input::Char('h')), vec![Effect::Redraw(0)]);
    stage.handle(0, Input::Char('i'));
    assert_eq!(value(&stage).as_deref(), Some("hi"));
    // 有文字在输入就算有标注：撤销可点。
    assert!(stage.button_enabled(ToolbarButton::Undo));
}

#[test]
fn enter_keeps_the_text_and_does_not_commit_the_screenshot() {
    let mut stage = typing("hi");
    let effects = stage.handle(0, Input::Key(Key::Enter));
    assert_eq!(effects, vec![Effect::Redraw(0)]);
    assert_eq!(stage.editing_on(), None);
    assert_eq!(texts(&stage).len(), 1);
}

#[test]
fn escape_drops_the_text_without_cancelling() {
    let mut stage = typing("hi");
    assert_eq!(
        stage.handle(0, Input::Key(Key::Escape)),
        vec![Effect::Redraw(0)]
    );
    assert!(texts(&stage).is_empty());
    assert!(!stage.annotations().any());
    // 文字框没了以后 Esc 才是取消截图。
    assert_eq!(
        stage.handle(0, Input::Key(Key::Escape)),
        vec![Effect::Cancel]
    );
}

#[test]
fn a_click_elsewhere_only_settles_the_text() {
    let mut stage = typing("hi");
    stage.handle(0, down(p(250, 180)));
    stage.handle(0, up(p(250, 180)));
    assert_eq!(stage.text_on(0), None);
    assert_eq!(texts(&stage).len(), 1);
    // 再点一下才开新的文字框；空框点别处落定时直接丢掉。
    stage.handle(0, down(p(250, 180)));
    stage.handle(0, up(p(250, 180)));
    assert!(stage.text_on(0).is_some());
    stage.handle(0, down(AT));
    assert_eq!(texts(&stage).len(), 1);
}

#[test]
fn keys_type_into_the_box_while_it_is_open() {
    let mut stage = typing("");
    assert!(stage.handle(0, Input::Key(Key::CopyColor)).is_empty());
    stage.handle(0, Input::Char('c'));
    stage.handle(0, Input::Char('\r'));
    assert_eq!(value(&stage).as_deref(), Some("c"));
    assert_eq!(
        stage.handle(0, Input::Key(Key::Backspace)),
        vec![Effect::Redraw(0)]
    );
    assert!(stage.handle(0, Input::Key(Key::Backspace)).is_empty());
    // Ctrl+Z 先丢掉这段文字。
    assert_eq!(
        stage.handle(0, Input::Key(Key::Undo)),
        vec![Effect::Redraw(0)]
    );
    assert_eq!(stage.text_on(0), None);
    // 没有文字框时字符和退格都不管。
    assert!(stage.handle(0, Input::Char('x')).is_empty());
    assert!(stage.handle(0, Input::Key(Key::Backspace)).is_empty());
}

#[test]
fn a_new_colour_recolours_the_text_and_a_new_tool_settles_it() {
    let mut stage = typing("a");
    click(&mut stage, ToolbarButton::Ink(Ink::Blue));
    assert_eq!(stage.text_on(0).map(|draft| draft.ink), Some(Ink::Blue));
    click(&mut stage, ToolbarButton::Tool(Tool::Rect));
    assert_eq!(stage.tool(), Some(Tool::Rect));
    assert_eq!(
        texts(&stage),
        vec![Annotation::Text {
            at: AT,
            text: "a".to_owned(),
            ink: Ink::Blue,
            font_px: text_font_px(1.5),
        }]
    );
}

#[test]
fn done_takes_the_text_still_being_typed() {
    let mut stage = typing("a");
    let effects = click(&mut stage, ToolbarButton::Done);
    assert!(effects
        .iter()
        .any(|effect| matches!(effect, Effect::Commit { .. })));
    assert_eq!(texts(&stage).len(), 1);
    assert_eq!(stage.editing_on(), None);
}

#[test]
fn a_double_click_on_a_fresh_box_keeps_it_open() {
    let mut stage = typing("");
    assert!(stage.handle(0, Input::DoubleClick { point: AT }).is_empty());
    assert!(stage.text_on(0).is_some());
}

/// 读屏经无障碍接口点按钮：和鼠标点一样，但只认正显示着的按钮。
#[test]
fn an_accessibility_invoke_acts_like_a_click() {
    let mut stage = typing("a");
    assert_eq!(
        stage.invoke(0, ToolbarButton::Ink(Ink::Green)),
        vec![Effect::Redraw(0)]
    );
    assert_eq!(stage.text_on(0).map(|draft| draft.ink), Some(Ink::Green));
    // 文字工具下面是颜色行，笔触行没显示。
    assert!(stage
        .invoke(0, ToolbarButton::Brush(Brush::Large))
        .is_empty());
    stage.invoke(0, ToolbarButton::Tool(Tool::Text));
    assert_eq!(stage.tool(), None);
    assert_eq!(texts(&stage).len(), 1);
}

/// 拖动中读屏点不了按钮（状态机不动，不能报成点成功），松手后恢复。
#[test]
fn buttons_are_not_invokable_mid_drag() {
    let mut stage = selected(1);
    assert!(stage.invokable(ToolbarButton::Cancel));
    stage.handle(0, down(p(150, 150)));
    assert!(!stage.invokable(ToolbarButton::Cancel));
    assert!(stage.invoke(0, ToolbarButton::Cancel).is_empty());
    stage.handle(0, up(p(150, 150)));
    assert!(stage.invokable(ToolbarButton::Cancel));
}

/// 网页版输入框上的右键什么都不做：这里右键只落定文字，不清选区；再点一下右键才照常清掉。
#[test]
fn a_right_click_while_typing_only_settles_the_text() {
    let mut stage = typing("a");
    assert_eq!(
        stage.handle(0, super::tests::right_click()),
        vec![Effect::Redraw(0)]
    );
    assert_eq!(stage.editing_on(), None);
    assert_eq!(stage.selection_on(0), Some(super::tests::SELECTED));
    assert_eq!(texts(&stage).len(), 1);
    stage.handle(0, super::tests::right_click());
    assert_eq!(stage.selection_on(0), None);
    assert!(!stage.annotations().any());
}
