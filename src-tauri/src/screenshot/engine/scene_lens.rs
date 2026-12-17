//! 0.4.7 新增的两层（对齐稿 4.1 / 4.2）：窗口吸附的悬停高亮、放大镜与取色信息条。

use super::{chip_size, size_label, SceneContext};
use crate::screenshot::engine::constants::{
    css_to_px, FONT_WEIGHT_REGULAR, SIZE_LABEL_FONT_CSS_PX, SIZE_LABEL_LINE_CSS_PX,
    SIZE_LABEL_PAD_X_CSS_PX, SIZE_LABEL_PAD_Y_CSS_PX, SIZE_LABEL_RADIUS_CSS_PX,
};
use crate::screenshot::engine::geometry::{RectF, Size, SizeF};
use crate::screenshot::engine::i18n::{self, KEY_MAGNIFIER_COPIED, KEY_MAGNIFIER_COPY_HINT};
use crate::screenshot::engine::layout_constants::{
    MAGNIFIER_BACKDROP, MAGNIFIER_BAR_LINES, MAGNIFIER_BORDER_CSS_PX, MAGNIFIER_CROSS_ALPHA,
    SNAP_RING_CSS_PX,
};
use crate::screenshot::engine::magnifier::{self, LensLayout};
use crate::screenshot::engine::painter::DrawOp;
use crate::screenshot::engine::state::Stage;

/// 光标下窗口的高亮：`brand` 色描边画在窗口矩形里面（整屏吸附时也不出屏），左上角标尺寸。
pub(super) fn snap_highlight(
    ops: &mut Vec<DrawOp>,
    stage: &Stage,
    screen: usize,
    ctx: &SceneContext<'_>,
) {
    let (Some(rect), Some(info)) = (stage.snap_hover(screen), stage.screen(screen)) else {
        return;
    };
    let ring = css_to_px(SNAP_RING_CSS_PX, info.scale);
    ops.push(DrawOp::StrokeRect {
        rect: rect.to_f().inflate(-ring / 2.0),
        width: ring,
        color: ctx.palette.brand,
    });
    size_label(ops, rect, info.scale, ctx);
}

/// 放大镜：取样框最近邻放大，中心像素描十字；下面信息条三行：坐标、颜色、「按 C 复制」或「已复制」。
pub(super) fn magnifier(
    ops: &mut Vec<DrawOp>,
    stage: &Stage,
    screen: usize,
    ctx: &SceneContext<'_>,
) {
    let (Some(point), Some(info)) = (stage.magnifier_on(screen), stage.screen(screen)) else {
        return;
    };
    let scale = info.scale;
    let color = ctx
        .pixels
        .pixel(point.x, point.y)
        .unwrap_or(MAGNIFIER_BACKDROP);
    let tip = if stage.copied() {
        KEY_MAGNIFIER_COPIED
    } else {
        KEY_MAGNIFIER_COPY_HINT
    };
    let lines = [
        magnifier::coordinates(point),
        magnifier::hex(color),
        i18n::text(ctx.locale, tip, &[]),
    ];
    let line = css_to_px(SIZE_LABEL_LINE_CSS_PX, scale);
    let pad_y = css_to_px(SIZE_LABEL_PAD_Y_CSS_PX, scale);
    let widest = lines
        .iter()
        .map(|text| chip_size(text, scale, ctx).width)
        .fold(0.0_f32, f32::max);
    let bar = SizeF {
        width: widest,
        height: line * f32::from(MAGNIFIER_BAR_LINES) + pad_y * 2.0,
    };
    let lens = magnifier::layout(point, bar, scale, info.size);
    lens_body(ops, &lens, info.size, scale, ctx);
    info_bar(ops, &lens, lines, scale, ctx);
}

fn lens_body(
    ops: &mut Vec<DrawOp>,
    lens: &LensLayout,
    viewport: Size,
    scale: f32,
    ctx: &SceneContext<'_>,
) {
    // 取样框伸出屏外的部分露出底色。
    ops.push(DrawOp::FillRect {
        rect: lens.lens,
        color: MAGNIFIER_BACKDROP,
    });
    if let Some((src, dst)) = lens.visible(viewport) {
        ops.push(DrawOp::ZoomedFrame { src, dst });
    }
    let cell = lens.center_cell();
    let cross = ctx.palette.brand.faded(MAGNIFIER_CROSS_ALPHA);
    // 十字：横条贯穿，竖条只画中心格上下两段，交叉处不叠两层。
    let bands = [
        RectF {
            x: lens.lens.x,
            width: lens.lens.width,
            ..cell
        },
        RectF {
            y: lens.lens.y,
            height: cell.y - lens.lens.y,
            ..cell
        },
        RectF {
            y: cell.y + cell.height,
            height: lens.lens.y + lens.lens.height - cell.y - cell.height,
            ..cell
        },
    ];
    ops.extend(
        bands
            .into_iter()
            .map(|rect| DrawOp::FillRect { rect, color: cross }),
    );
    let border = css_to_px(MAGNIFIER_BORDER_CSS_PX, scale);
    ops.push(DrawOp::StrokeRect {
        rect: cell.inflate(-border / 2.0),
        width: border,
        color: ctx.palette.brand,
    });
    ops.push(DrawOp::StrokeRect {
        rect: lens.lens.inflate(-border / 2.0),
        width: border,
        color: ctx.palette.line,
    });
}

fn info_bar(
    ops: &mut Vec<DrawOp>,
    lens: &LensLayout,
    lines: [String; 3],
    scale: f32,
    ctx: &SceneContext<'_>,
) {
    ops.push(DrawOp::RoundedRect {
        rect: lens.bar,
        radius: css_to_px(SIZE_LABEL_RADIUS_CSS_PX, scale),
        fill: ctx.palette.scrim_soft,
        stroke: None,
    });
    let line = css_to_px(SIZE_LABEL_LINE_CSS_PX, scale);
    let pad_x = css_to_px(SIZE_LABEL_PAD_X_CSS_PX, scale);
    let pad_y = css_to_px(SIZE_LABEL_PAD_Y_CSS_PX, scale);
    let mut y = lens.bar.y + pad_y;
    for text in lines {
        ops.push(DrawOp::Text {
            text,
            rect: RectF {
                x: lens.bar.x + pad_x,
                y,
                width: lens.bar.width - pad_x * 2.0,
                height: line,
            },
            size: css_to_px(SIZE_LABEL_FONT_CSS_PX, scale),
            weight: FONT_WEIGHT_REGULAR,
            color: ctx.palette.on_scrim,
        });
        y += line;
    }
}
