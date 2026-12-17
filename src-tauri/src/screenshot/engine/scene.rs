//! 状态 → 绘制指令。外观照 0.4.6 的 `SelectionFrame.tsx` / `OverlayStage.tsx` / `OverlayToolbar.tsx`：
//! 冻结帧打底，标注裁剪到选区画在上面；没有选区整屏压暗、顶部居中提示；有选区时只压选区外四块，
//! 选区外侧 1px 主题色描边、8 个手柄（拉框、移动时不画）、左上角尺寸标签、工具条；被别的屏认领时
//! 整屏再压暗一层。0.4.7 新增的窗口吸附高亮与放大镜画在最上面。
//!
//! 标注见 `scene_annot.rs`，文字与输入中的文字框见 `scene_text.rs`，工具条与悬停提示见
//! `scene_toolbar.rs`，放大镜与吸附高亮见 `scene_lens.rs`。

#[path = "scene_annot.rs"]
mod annot;
#[path = "scene_lens.rs"]
mod lens;
#[path = "scene_text.rs"]
mod text;
#[path = "scene_toolbar.rs"]
mod toolbar;

// 只有 Windows 原生截图层（`screenshot::win::native`）和本模块的测试用到。
#[cfg(any(windows, test))]
pub(crate) use text::{on_text_draft, text_caret};

use std::cell::RefCell;

use super::constants::{
    css_to_px, FONT_WEIGHT_REGULAR, HANDLE_BORDER_CSS_PX, HANDLE_RADIUS_CSS_PX, HANDLE_SIZE_CSS_PX,
    HINT_FONT_CSS_PX, HINT_LINE_CSS_PX, HINT_PAD_X_CSS_PX, HINT_PAD_Y_CSS_PX, HINT_TOP_CSS_PX,
    SELECTION_RING_CSS_PX, SIZE_LABEL_FONT_CSS_PX, SIZE_LABEL_GAP_CSS_PX, SIZE_LABEL_LINE_CSS_PX,
    SIZE_LABEL_PAD_X_CSS_PX, SIZE_LABEL_PAD_Y_CSS_PX, SIZE_LABEL_RADIUS_CSS_PX,
};
use super::geometry::{handle_center, place_size_label, Handle, Point, Rect, RectF, SizeF};
use super::i18n::{self, KEY_COMMIT_FAILED, KEY_HINT_SELECT, KEY_SELECTION_SIZE};
use super::mosaic::{ColorCache, PixelSource};
use super::painter::{DrawOp, TextMeasure};
use super::palette::Palette;
use super::state::Stage;

/// 画一屏要的外部条件。
pub(crate) struct SceneContext<'a> {
    pub(crate) palette: &'a Palette,
    /// 已解析好的语言包名（[`i18n::resolve_locale`]）。
    pub(crate) locale: &'a str,
    pub(crate) measure: &'a dyn TextMeasure,
    /// 这屏的冻结帧：马赛克取平均色、放大镜取中心像素颜色。
    pub(crate) pixels: PixelSource<'a>,
    /// 这屏马赛克格子的平均色缓存，跨帧重绘复用。
    pub(crate) mosaic_cache: &'a RefCell<ColorCache>,
}

/// 第 `screen` 块屏的覆盖层画面。
pub(crate) fn build(stage: &Stage, screen: usize, ctx: &SceneContext<'_>) -> Vec<DrawOp> {
    let Some(info) = stage.screen(screen) else {
        return Vec::new();
    };
    let scale = info.scale;
    let full = Rect {
        x: 0,
        y: 0,
        width: info.size.width,
        height: info.size.height,
    };
    let mut ops = vec![DrawOp::FrozenFrame {
        src: full,
        dst: full,
    }];
    let selection = stage.selection_on(screen);
    if let Some(selection) = selection {
        let preview = annot::Canvas {
            clip: selection,
            origin: Point::default(),
            outline_scale: Some(scale),
        };
        annot::annotations(&mut ops, stage.annotations(), &preview, ctx);
    }
    mask(&mut ops, full, selection, ctx.palette);
    let inactive = stage.inactive(screen);
    if inactive {
        ops.push(DrawOp::FillRect {
            rect: full.to_f(),
            color: ctx.palette.scrim,
        });
    }
    if let Some(selection) = selection {
        let ring = css_to_px(SELECTION_RING_CSS_PX, scale);
        ops.push(DrawOp::StrokeRect {
            rect: selection.to_f().inflate(ring / 2.0),
            width: ring,
            color: ctx.palette.brand,
        });
        if stage.handles_shown() {
            handles(&mut ops, selection, scale, ctx.palette);
        }
        size_label(&mut ops, selection, scale, ctx);
        text::draft(&mut ops, stage, screen, ctx);
    }
    lens::snap_highlight(&mut ops, stage, screen, ctx);
    toolbar::toolbar(&mut ops, stage, screen, ctx);
    if stage.commit_failed_shown() {
        hint(&mut ops, full, KEY_COMMIT_FAILED, scale, ctx);
    } else if selection.is_none() && !inactive && stage.idle() {
        hint(&mut ops, full, KEY_HINT_SELECT, scale, ctx);
    }
    lens::magnifier(&mut ops, stage, screen, ctx);
    toolbar::tooltip(&mut ops, stage, screen, ctx);
    ops
}

/// 导出画布（选区大小）上的指令：冻结帧里选区那块 + 标注（平移到画布坐标），不画压暗、描边、
/// 手柄、标签和拖动中的虚线框。
pub(crate) fn export(stage: &Stage, selection: Rect, ctx: &SceneContext<'_>) -> Vec<DrawOp> {
    let mut ops = vec![DrawOp::FrozenFrame {
        src: selection,
        dst: Rect {
            x: 0,
            y: 0,
            ..selection
        },
    }];
    let canvas = annot::Canvas {
        clip: selection,
        origin: Point {
            x: selection.x,
            y: selection.y,
        },
        outline_scale: None,
    };
    annot::annotations(&mut ops, stage.annotations(), &canvas, ctx);
    ops
}

/// 选区外的压暗：没有选区时整屏，有选区时上、下、左、右四块。
fn mask(ops: &mut Vec<DrawOp>, full: Rect, selection: Option<Rect>, palette: &Palette) {
    let color = palette.scrim;
    let Some(sel) = selection else {
        ops.push(DrawOp::FillRect {
            rect: full.to_f(),
            color,
        });
        return;
    };
    let blocks = [
        Rect {
            height: sel.y,
            ..full
        },
        Rect {
            y: sel.bottom(),
            height: full.height - sel.bottom(),
            ..full
        },
        Rect {
            x: 0,
            y: sel.y,
            width: sel.x,
            height: sel.height,
        },
        Rect {
            x: sel.right(),
            y: sel.y,
            width: full.width - sel.right(),
            height: sel.height,
        },
    ];
    for block in blocks
        .into_iter()
        .filter(|block| block.width > 0 && block.height > 0)
    {
        ops.push(DrawOp::FillRect {
            rect: block.to_f(),
            color,
        });
    }
}

fn handles(ops: &mut Vec<DrawOp>, selection: Rect, scale: f32, palette: &Palette) {
    let size = css_to_px(HANDLE_SIZE_CSS_PX, scale);
    let border = css_to_px(HANDLE_BORDER_CSS_PX, scale);
    for handle in Handle::ALL {
        let (cx, cy) = handle_center(selection, handle);
        let outer = RectF {
            x: cx - size / 2.0,
            y: cy - size / 2.0,
            width: size,
            height: size,
        };
        // 和 CSS 的 border-box 一致：边框画在 8px 方块里面。
        ops.push(DrawOp::RoundedRect {
            rect: outer.inflate(-border / 2.0),
            radius: css_to_px(HANDLE_RADIUS_CSS_PX, scale),
            fill: palette.on_scrim,
            stroke: Some((palette.brand, border)),
        });
    }
}

/// 压暗底白字小标签（尺寸标签、悬停提示）的外框尺寸。
fn chip_size(text: &str, scale: f32, ctx: &SceneContext<'_>) -> SizeF {
    let font = css_to_px(SIZE_LABEL_FONT_CSS_PX, scale);
    let pad_x = css_to_px(SIZE_LABEL_PAD_X_CSS_PX, scale);
    let pad_y = css_to_px(SIZE_LABEL_PAD_Y_CSS_PX, scale);
    SizeF {
        width: ctx.measure.text_width(text, font, FONT_WEIGHT_REGULAR) + pad_x * 2.0,
        height: css_to_px(SIZE_LABEL_LINE_CSS_PX, scale) + pad_y * 2.0,
    }
}

fn push_chip(ops: &mut Vec<DrawOp>, text: String, rect: RectF, scale: f32, ctx: &SceneContext<'_>) {
    ops.push(DrawOp::RoundedRect {
        rect,
        radius: css_to_px(SIZE_LABEL_RADIUS_CSS_PX, scale),
        fill: ctx.palette.scrim_soft,
        stroke: None,
    });
    ops.push(DrawOp::Text {
        text,
        rect,
        size: css_to_px(SIZE_LABEL_FONT_CSS_PX, scale),
        weight: FONT_WEIGHT_REGULAR,
        color: ctx.palette.on_scrim,
    });
}

/// `rect` 左上角外侧的「宽 × 高」标签（选区与吸附高亮共用）。
fn size_label(ops: &mut Vec<DrawOp>, rect: Rect, scale: f32, ctx: &SceneContext<'_>) {
    let args = [
        ("width", rect.width.to_string()),
        ("height", rect.height.to_string()),
    ];
    let text = i18n::text(ctx.locale, KEY_SELECTION_SIZE, &args);
    let size = chip_size(&text, scale, ctx);
    let gap = css_to_px(SIZE_LABEL_GAP_CSS_PX, scale);
    let (x, y) = place_size_label(rect.to_f(), size, gap);
    let chip = RectF {
        x,
        y,
        width: size.width,
        height: size.height,
    };
    push_chip(ops, text, chip, scale, ctx);
}

/// 顶部居中的胶囊提示。
fn hint(ops: &mut Vec<DrawOp>, full: Rect, key: &str, scale: f32, ctx: &SceneContext<'_>) {
    let text = i18n::text(ctx.locale, key, &[]);
    let font = css_to_px(HINT_FONT_CSS_PX, scale);
    let width = ctx.measure.text_width(&text, font, FONT_WEIGHT_REGULAR)
        + css_to_px(HINT_PAD_X_CSS_PX, scale) * 2.0;
    let height = css_to_px(HINT_LINE_CSS_PX, scale) + css_to_px(HINT_PAD_Y_CSS_PX, scale) * 2.0;
    let rect = RectF {
        x: (full.width as f32 - width) / 2.0,
        y: css_to_px(HINT_TOP_CSS_PX, scale),
        width,
        height,
    };
    ops.push(DrawOp::RoundedRect {
        rect,
        radius: height / 2.0,
        fill: ctx.palette.scrim_soft,
        stroke: None,
    });
    ops.push(DrawOp::Text {
        text,
        rect,
        size: font,
        weight: FONT_WEIGHT_REGULAR,
        color: ctx.palette.on_scrim,
    });
}

#[cfg(test)]
#[path = "scene_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "scene_text_tests.rs"]
mod text_tests;
