//! 场景指令：只核结构（层次、压暗块、手柄数、提示、工具条、放大镜、标注裁剪），像素外观由实机截图对比。

use super::*;
use crate::screenshot::engine::constants::MOSAIC_BLOCK_PX;
use crate::screenshot::engine::geometry::{Point, Size};
use crate::screenshot::engine::input::{Button, Input, Key};
use crate::screenshot::engine::painter::Color;
use crate::screenshot::engine::palette::LIGHT;
use crate::screenshot::engine::state::ScreenInfo;
use crate::screenshot::engine::toolbar::ToolbarButton;
use crate::screenshot::engine::tools::{Brush, Tool};

/// 每个字符宽 = 字号的一半，够测摆放。
pub(super) struct HalfEm;

impl TextMeasure for HalfEm {
    fn text_width(&self, text: &str, size: f32, _weight: u16) -> f32 {
        text.chars().count() as f32 * size / 2.0
    }
}

const SIZE: Size = Size {
    width: 800,
    height: 600,
};
const BYTES_PER_PIXEL: usize = 4;
/// 冻结帧整屏填这个灰（BGRA 四个字节一样），放大镜取色应读到 `#404040`。
const GRAY: u8 = 0x40;

/// 用一块纯灰冻结帧画第 `screen` 屏。
pub(super) fn draw(stage: &Stage, screen: usize) -> Vec<DrawOp> {
    with_ctx(|ctx| build(stage, screen, ctx))
}

pub(super) fn with_ctx<R>(run: impl FnOnce(&SceneContext<'_>) -> R) -> R {
    let pixels = vec![GRAY; SIZE.width as usize * SIZE.height as usize * BYTES_PER_PIXEL];
    let cache = RefCell::new(ColorCache::new());
    let ctx = SceneContext {
        palette: &LIGHT,
        locale: "en-US",
        measure: &HalfEm,
        pixels: PixelSource {
            bgra: &pixels,
            size: SIZE,
        },
        mosaic_cache: &cache,
    };
    run(&ctx)
}

pub(super) fn stage(screens: usize) -> Stage {
    let infos = vec![
        ScreenInfo {
            size: SIZE,
            scale: 1.0
        };
        screens
    ];
    Stage::new(infos, Brush::default(), Vec::new())
}

pub(super) fn press(stage: &mut Stage, point: Point) {
    let input = Input::PointerDown {
        point,
        button: Button::Left,
    };
    stage.handle(0, input);
}

pub(super) fn release(stage: &mut Stage, point: Point) {
    let input = Input::PointerUp {
        point,
        button: Button::Left,
    };
    stage.handle(0, input);
}

pub(super) fn select(stage: &mut Stage, from: Point, to: Point) {
    press(stage, from);
    stage.handle(0, Input::PointerMove { point: to });
    release(stage, to);
}

pub(super) fn click_button(stage: &mut Stage, button: ToolbarButton) {
    let layout = stage.toolbar_on(0).expect("toolbar shown");
    let (_, rect) = layout
        .buttons
        .into_iter()
        .find(|(candidate, _)| *candidate == button)
        .expect("button laid out");
    let at = Point {
        x: (rect.x + rect.width / 2.0) as i32,
        y: (rect.y + rect.height / 2.0) as i32,
    };
    press(stage, at);
    release(stage, at);
}

/// 压暗块（`scrim` 色的整块填充）个数。
fn scrims(ops: &[DrawOp]) -> usize {
    ops.iter()
        .filter(|op| matches!(op, DrawOp::FillRect { color, .. } if *color == LIGHT.scrim))
        .count()
}

/// 带边的圆角块个数。浅色里手柄底（`on_scrim`）和面板底（`surface_overlay`）都是白，
/// 光看底色分不开，要连边色一起看（手柄品牌色边，面板分割线色边）。
fn framed(ops: &[DrawOp], fill: Color, edge: Color) -> usize {
    ops.iter()
        .filter(|op| {
            matches!(op, DrawOp::RoundedRect { fill: f, stroke: Some((e, _)), .. }
                if *f == fill && *e == edge)
        })
        .count()
}

/// 手柄（白底品牌色边的小方块）个数。
fn handles(ops: &[DrawOp]) -> usize {
    framed(ops, LIGHT.on_scrim, LIGHT.brand)
}

/// 工具条面板（`surface_overlay` 底、分割线色边）个数。
fn panels(ops: &[DrawOp]) -> usize {
    framed(ops, LIGHT.surface_overlay, LIGHT.line)
}

pub(super) fn texts(ops: &[DrawOp]) -> Vec<&str> {
    ops.iter()
        .filter_map(|op| match op {
            DrawOp::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

pub(super) const FROM: Point = Point { x: 100, y: 100 };
pub(super) const TO: Point = Point { x: 300, y: 200 };

#[test]
fn idle_screen_is_fully_dimmed_with_the_hint_on_top() {
    let ops = draw(&stage(1), 0);
    assert!(matches!(ops[0], DrawOp::FrozenFrame { .. }));
    assert_eq!(scrims(&ops), 1);
    assert_eq!(texts(&ops).len(), 1);
    assert_eq!(panels(&ops), 0);
}

#[test]
fn selection_dims_four_blocks_and_draws_ring_handles_label_and_toolbar() {
    let mut stage = stage(1);
    select(&mut stage, FROM, TO);
    let ops = draw(&stage, 0);
    assert_eq!(scrims(&ops), 4);
    assert_eq!(handles(&ops), 8);
    assert_eq!(panels(&ops), 1);
    assert_eq!(texts(&ops), vec!["200 × 100"]);
}

#[test]
fn picking_an_ink_tool_adds_the_colour_row() {
    let mut stage = stage(1);
    select(&mut stage, FROM, TO);
    click_button(&mut stage, ToolbarButton::Tool(Tool::Rect));
    let ops = draw(&stage, 0);
    assert_eq!(panels(&ops), 2);
    let dots = ops
        .iter()
        .filter(|op| matches!(op, DrawOp::Circle { fill: Some(_), .. }))
        .count();
    assert_eq!(dots, 4);
}

#[test]
fn selection_touching_the_edges_skips_empty_blocks() {
    let mut stage = stage(1);
    select(&mut stage, Point { x: 0, y: 0 }, Point { x: 800, y: 300 });
    assert_eq!(scrims(&draw(&stage, 0)), 1);
}

#[test]
fn the_other_screen_gets_an_extra_scrim_and_no_hint() {
    let mut stage = stage(2);
    select(&mut stage, FROM, TO);
    let ops = draw(&stage, 1);
    assert_eq!(scrims(&ops), 2);
    assert!(texts(&ops).is_empty());
}

#[test]
fn a_rejected_commit_shows_the_failure_hint() {
    let mut stage = stage(1);
    select(&mut stage, FROM, TO);
    stage.handle(0, Input::Key(Key::Enter));
    stage.commit_failed();
    let ops = draw(&stage, 0);
    assert_eq!(texts(&ops).len(), 2);
}

#[test]
fn hovering_without_a_selection_shows_the_magnifier_with_the_pixel_colour() {
    let mut stage = stage(1);
    stage.handle(0, Input::PointerMove { point: FROM });
    let ops = draw(&stage, 0);
    assert!(ops
        .iter()
        .any(|op| matches!(op, DrawOp::ZoomedFrame { .. })));
    let texts = texts(&ops);
    assert!(texts.contains(&"100, 100"));
    assert!(texts.contains(&"#404040"));
}

#[test]
fn annotations_are_clipped_to_the_selection() {
    let mut stage = stage(1);
    select(&mut stage, FROM, TO);
    click_button(&mut stage, ToolbarButton::Tool(Tool::Arrow));
    select(
        &mut stage,
        Point { x: 120, y: 120 },
        Point { x: 200, y: 180 },
    );
    let ops = draw(&stage, 0);
    let push = ops
        .iter()
        .position(|op| matches!(op, DrawOp::PushClip { .. }))
        .expect("clip pushed");
    assert!(matches!(ops[push + 1], DrawOp::Path { .. }));
    assert_eq!(ops[push + 2], DrawOp::PopClip);
}

#[test]
fn export_draws_the_selected_frame_and_shifts_annotations_to_the_canvas() {
    let mut stage = stage(1);
    select(&mut stage, FROM, TO);
    let rect = stage.selection_on(0).expect("selected");
    let bare = with_ctx(|ctx| export(&stage, rect, ctx));
    assert_eq!(
        bare,
        vec![DrawOp::FrozenFrame {
            src: rect,
            dst: Rect {
                x: 0,
                y: 0,
                width: 200,
                height: 100
            }
        }]
    );
    click_button(&mut stage, ToolbarButton::Tool(Tool::MosaicBox));
    // 起点避开选区左上角的手柄（按在手柄上是拉选区，和网页版 pressAction 一致）。
    let start = Point { x: 110, y: 110 };
    select(&mut stage, start, Point { x: 150, y: 140 });
    let ops = with_ctx(|ctx| export(&stage, rect, ctx));
    let clip = RectF {
        x: 0.0,
        y: 0.0,
        width: 200.0,
        height: 100.0,
    };
    assert_eq!(ops[1], DrawOp::PushClip { rect: clip });
    // 格子按整屏 12px 网格对齐：第一格在屏上 (108, 108)，不跟框的起点走；平移到画布是 (8, 8)。
    let first = (start.x / MOSAIC_BLOCK_PX * MOSAIC_BLOCK_PX - FROM.x) as f32;
    assert!(ops.iter().any(|op| matches!(
        op,
        DrawOp::FillRect { rect, .. } if rect.x == first && rect.y == first
    )));
}
