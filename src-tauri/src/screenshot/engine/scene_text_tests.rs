//! 文字的绘制指令：输入中的文字框（文字、插入点、虚线框）只在预览里，落定的文字预览、导出都画，
//! 导出时平移到画布坐标。缩放 1：字号 18，行框高 22.5，量宽按每字半个字号。

use super::tests::{
    click_button, draw, press, release, select, stage, texts, with_ctx, HalfEm, FROM, TO,
};
use super::*;
use crate::screenshot::engine::constants::TEXT_FONT_WEIGHT;
use crate::screenshot::engine::input::{Input, Key};
use crate::screenshot::engine::palette::LIGHT;
use crate::screenshot::engine::state::Stage;
use crate::screenshot::engine::toolbar::ToolbarButton;
use crate::screenshot::engine::tools::{Ink, Tool};

const AT: Point = Point { x: 150, y: 150 };
/// 两个字 × 半个字号（18）。
const AB_WIDTH: f32 = 18.0;
const LINE_HEIGHT: f32 = 22.5;

/// 选好区，在 [`AT`] 开文字框打 “ab”。
fn typing_ab() -> Stage {
    let mut stage = stage(1);
    select(&mut stage, FROM, TO);
    click_button(&mut stage, ToolbarButton::Tool(Tool::Text));
    press(&mut stage, AT);
    release(&mut stage, AT);
    stage.handle(0, Input::Char('a'));
    stage.handle(0, Input::Char('b'));
    stage
}

fn ab_at(x: f32, y: f32) -> DrawOp {
    DrawOp::Text {
        text: "ab".to_owned(),
        rect: RectF {
            x,
            y,
            width: AB_WIDTH,
            height: LINE_HEIGHT,
        },
        size: 18.0,
        weight: TEXT_FONT_WEIGHT,
        color: Ink::Red.color(),
    }
}

fn dashed_brand_frames(ops: &[DrawOp]) -> usize {
    ops.iter()
        .filter(|op| match op {
            DrawOp::Path { color, style, .. } => *color == LIGHT.brand && style.dash.is_some(),
            _ => false,
        })
        .count()
}

#[test]
fn the_text_being_typed_shows_its_caret_and_a_dashed_frame() {
    let stage = typing_ab();
    let ops = draw(&stage, 0);
    assert!(ops.contains(&ab_at(150.0, 150.0)));
    let caret = RectF {
        x: 150.0 + AB_WIDTH,
        y: 150.0 + (LINE_HEIGHT - 18.0) / 2.0,
        width: 1.0,
        height: 18.0,
    };
    assert!(ops.contains(&DrawOp::FillRect {
        rect: caret,
        color: Ink::Red.color(),
    }));
    assert_eq!(dashed_brand_frames(&ops), 1);
    assert_eq!(text_caret(&stage, 0, &HalfEm), Some(caret));
    // 输入中的文字不进导出。
    let rect = stage.selection_on(0).expect("selected");
    let exported = with_ctx(|ctx| export(&stage, rect, ctx));
    assert!(!texts(&exported).contains(&"ab"));
}

/// 文字框的命中范围就是行框（左上角 = 按下处，宽 = 文字宽 + 插入点，不窄于最小宽度），右下边不算。
#[test]
fn a_press_inside_the_text_box_is_recognised() {
    let stage = typing_ab();
    assert!(on_text_draft(&stage, 0, AT, &HalfEm));
    assert!(on_text_draft(&stage, 0, Point { x: 160, y: 170 }, &HalfEm));
    assert!(!on_text_draft(&stage, 0, Point { x: 149, y: 150 }, &HalfEm));
    assert!(!on_text_draft(&stage, 0, Point { x: 160, y: 173 }, &HalfEm));
    assert!(!on_text_draft(&stage, 0, Point { x: 290, y: 150 }, &HalfEm));
}

/// 选区占满整屏时工具条摆在选区里：紧贴工具条上方开文字框，行框会伸到第一个按钮上；
/// 点重叠处仍是点按钮（不算点在文字框里），按钮照常生效。
#[test]
fn the_toolbar_wins_where_it_overlaps_the_text_box() {
    let mut stage = stage(1);
    let size = stage.screen(0).expect("screen").size;
    let corner = Point {
        x: size.width - 1,
        y: size.height - 1,
    };
    select(&mut stage, Point { x: 0, y: 0 }, corner);
    click_button(&mut stage, ToolbarButton::Tool(Tool::Text));
    let layout = stage.toolbar_on(0).expect("toolbar shown");
    let (button, rect) = layout.buttons[0];
    let open = Point {
        x: rect.x as i32,
        y: layout.bounds.y as i32 - 8,
    };
    press(&mut stage, open);
    release(&mut stage, open);
    assert!(stage.text_on(0).is_some());
    let overlap = Point {
        x: rect.x as i32 + 1,
        y: rect.y as i32 + 1,
    };
    // 前提：重叠处确实在行框里（行框从按下处往下一行高）。
    assert!((overlap.y as f32) < open.y as f32 + LINE_HEIGHT);
    assert!(!on_text_draft(&stage, 0, overlap, &HalfEm));
    press(&mut stage, overlap);
    release(&mut stage, overlap);
    assert_eq!(button, ToolbarButton::Tool(Tool::Rect));
    assert_eq!(stage.tool(), Some(Tool::Rect));
    assert!(stage.text_on(0).is_none());
}

#[test]
fn settled_text_is_drawn_without_the_frame_and_exported_on_the_canvas() {
    let mut stage = typing_ab();
    stage.handle(0, Input::Key(Key::Enter));
    let ops = draw(&stage, 0);
    assert!(ops.contains(&ab_at(150.0, 150.0)));
    assert_eq!(dashed_brand_frames(&ops), 0);
    assert_eq!(text_caret(&stage, 0, &HalfEm), None);
    let rect = stage.selection_on(0).expect("selected");
    let exported = with_ctx(|ctx| export(&stage, rect, ctx));
    let (x, y) = ((AT.x - FROM.x) as f32, (AT.y - FROM.y) as f32);
    assert!(exported.contains(&ab_at(x, y)));
}
