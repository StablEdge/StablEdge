//! 文字标注的绘制指令（移植 `renderAnnotations.ts` 的 `drawText` 与 `OverlayTextInput.tsx` 的外观）。
//!
//! 落定的文字和输入中的文字用同一组字号、字重、行高，摆在同一个“行框”里（左上角 = 按下处，
//! 高 = 字号 × 行高倍数，文字在框里垂直居中），落定前后位置不跳。输入中的文字框另画插入点和
//! 主题色虚线外框，只在预览里画，不进导出。

use super::annot::{box_figure, Canvas};
use super::SceneContext;
use crate::screenshot::engine::annotation::TextDraft;
use crate::screenshot::engine::constants::{
    css_to_px, TEXT_CARET_CSS_PX, TEXT_FONT_WEIGHT, TEXT_LINE_HEIGHT, TEXT_MIN_WIDTH_CSS_PX,
    TEXT_OUTLINE_CSS_PX, TEXT_OUTLINE_DASH_CSS_PX,
};
use crate::screenshot::engine::geometry::{Point, RectF};
use crate::screenshot::engine::painter::{Color, DrawOp, LineStyle, TextMeasure};
use crate::screenshot::engine::state::Stage;

/// 插入点、虚线框至少 1 物理像素宽。
const MIN_LINE_PX: f32 = 1.0;

/// 一段文字的行框。
fn line_box(x: f32, y: f32, width: f32, font_px: i32) -> RectF {
    RectF {
        x,
        y,
        width,
        height: font_px as f32 * TEXT_LINE_HEIGHT,
    }
}

/// 一段文字：在行框里画，行框宽就是文字宽（指令按框居中，框和字一样宽就等于左对齐）。
fn text_op(
    text: &str,
    x: f32,
    y: f32,
    font_px: i32,
    color: Color,
    measure: &dyn TextMeasure,
) -> DrawOp {
    let size = font_px as f32;
    let width = measure.text_width(text, size, TEXT_FONT_WEIGHT);
    DrawOp::Text {
        text: text.to_owned(),
        rect: line_box(x, y, width, font_px),
        size,
        weight: TEXT_FONT_WEIGHT,
        color,
    }
}

/// 落定的文字标注（预览与导出共用，`canvas` 决定原点）。
pub(super) fn annotation(
    ops: &mut Vec<DrawOp>,
    canvas: &Canvas,
    at: Point,
    text: &str,
    color: Color,
    font_px: i32,
    measure: &dyn TextMeasure,
) {
    let (x, y) = canvas.point(at);
    ops.push(text_op(text, x, y, font_px, color, measure));
}

/// 输入中文字框的几何：外框（随文字变宽，不窄于最小宽度）与插入点（紧跟文字末尾，高一个字号）。
struct DraftLayout {
    frame: RectF,
    caret: RectF,
}

fn layout(draft: &TextDraft, scale: f32, measure: &dyn TextMeasure) -> DraftLayout {
    let size = draft.font_px as f32;
    let text_width = measure.text_width(&draft.value, size, TEXT_FONT_WEIGHT);
    let caret_width = css_to_px(TEXT_CARET_CSS_PX, scale).max(MIN_LINE_PX);
    let (x, y) = (draft.at.x as f32, draft.at.y as f32);
    let width = (text_width + caret_width).max(css_to_px(TEXT_MIN_WIDTH_CSS_PX, scale));
    let frame = line_box(x, y, width, draft.font_px);
    DraftLayout {
        frame,
        caret: RectF {
            x: x + text_width,
            y: y + (frame.height - size) / 2.0,
            width: caret_width,
            height: size,
        },
    }
}

/// 预览里输入中的文字：文字、插入点、主题色虚线外框（`outline-dashed outline-1`，画在框外）。
pub(super) fn draft(ops: &mut Vec<DrawOp>, stage: &Stage, screen: usize, ctx: &SceneContext<'_>) {
    let (Some(draft), Some(info)) = (stage.text_on(screen), stage.screen(screen)) else {
        return;
    };
    let layout = layout(draft, info.scale, ctx.measure);
    let color = draft.ink.color();
    if !draft.value.is_empty() {
        let (x, y) = (layout.frame.x, layout.frame.y);
        ops.push(text_op(
            &draft.value,
            x,
            y,
            draft.font_px,
            color,
            ctx.measure,
        ));
    }
    ops.push(DrawOp::FillRect {
        rect: layout.caret,
        color,
    });
    let outline = css_to_px(TEXT_OUTLINE_CSS_PX, info.scale).max(MIN_LINE_PX);
    let dash = css_to_px(TEXT_OUTLINE_DASH_CSS_PX, info.scale);
    ops.push(DrawOp::Path {
        figures: vec![box_figure(layout.frame.inflate(outline / 2.0))],
        width: outline,
        color: ctx.palette.brand,
        style: LineStyle {
            round: false,
            dash: Some((dash, dash)),
        },
    });
}

/// 这一点是否落在输入中的文字框里（本屏物理像素）。网页版输入框自己吃掉按下：点在框里接着打，
/// 不落定也不清选区；平台层据此把这一下挡在状态机外面（框宽要量字，状态机里没有量字的工具）。
/// 工具条画在文字框上面，和状态机一样先看工具条：行框伸到工具条上时，点工具条照常算点按钮。
pub(crate) fn on_text_draft(
    stage: &Stage,
    screen: usize,
    point: Point,
    measure: &dyn TextMeasure,
) -> bool {
    if stage
        .toolbar_on(screen)
        .is_some_and(|layout| layout.contains(point))
    {
        return false;
    }
    let (Some(draft), Some(info)) = (stage.text_on(screen), stage.screen(screen)) else {
        return false;
    };
    let frame = layout(draft, info.scale, measure).frame;
    let (x, y) = (point.x as f32, point.y as f32);
    x >= frame.x && x < frame.x + frame.width && y >= frame.y && y < frame.y + frame.height
}

/// 输入中文字的插入点（本屏物理像素）：平台层把输入法的组字窗、候选窗摆在这里。
pub(crate) fn text_caret(stage: &Stage, screen: usize, measure: &dyn TextMeasure) -> Option<RectF> {
    let draft = stage.text_on(screen)?;
    let info = stage.screen(screen)?;
    Some(layout(draft, info.scale, measure).caret)
}
