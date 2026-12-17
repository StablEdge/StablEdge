//! 工具条与悬停提示的绘制指令，外观照 `OverlayToolbar.tsx` 的 Tailwind 类名：面板
//! `rounded-xl border-line bg-surface-overlay shadow-lg`，按钮 `rounded-lg hover:bg-surface-hover`，
//! 选中 `bg-brand-soft text-brand`，禁用 `opacity-40`；取消、完成用危险色、成功色。

use super::{chip_size, push_chip, SceneContext};
use crate::screenshot::engine::constants::css_to_px;
use crate::screenshot::engine::geometry::{clamp, RectF};
use crate::screenshot::engine::i18n;
use crate::screenshot::engine::icons::{icon_ops, Icon};
use crate::screenshot::engine::layout_constants::{
    BRUSH_BUTTON_RADIUS_CSS_PX, BUTTON_RADIUS_CSS_PX, DISABLED_OPACITY, ICON_CSS_PX,
    INK_RING_CSS_PX, INK_RING_OFFSET_CSS_PX, PANEL_BORDER_CSS_PX, PANEL_RADIUS_CSS_PX,
    SHADOW_COLOR, SHADOW_LAYERS, SHADOW_OFFSET_Y_CSS_PX, SHADOW_SPREAD_CSS_PX, TOOLTIP_GAP_CSS_PX,
};
use crate::screenshot::engine::painter::{Color, DrawOp};
use crate::screenshot::engine::palette::Palette;
use crate::screenshot::engine::state::Stage;
use crate::screenshot::engine::toolbar::ToolbarButton;
use crate::screenshot::engine::tools::Brush;

const FULL_OPACITY: f32 = 1.0;

/// 一个按钮画成什么样。
struct Look {
    enabled: bool,
    active: bool,
    hovered: bool,
}

impl Look {
    /// 底色：选中 > 悬停（禁用时不显示悬停）> 透明。
    fn background(&self, palette: &Palette) -> Option<Color> {
        if self.active {
            Some(palette.brand_soft)
        } else if self.hovered && self.enabled {
            Some(palette.surface_hover)
        } else {
            None
        }
    }

    fn opacity(&self) -> f32 {
        if self.enabled {
            FULL_OPACITY
        } else {
            DISABLED_OPACITY
        }
    }
}

pub(super) fn toolbar(ops: &mut Vec<DrawOp>, stage: &Stage, screen: usize, ctx: &SceneContext<'_>) {
    let (Some(layout), Some(info)) = (stage.toolbar_on(screen), stage.screen(screen)) else {
        return;
    };
    let (scale, palette) = (info.scale, ctx.palette);
    panel(ops, layout.panel, scale, palette);
    if let Some((_, row)) = layout.row {
        panel(ops, row, scale, palette);
    }
    ops.extend(layout.separators.iter().map(|rect| DrawOp::FillRect {
        rect: *rect,
        color: palette.line,
    }));
    for &(button, rect) in &layout.buttons {
        let look = Look {
            enabled: stage.button_enabled(button),
            active: stage.button_active(button),
            hovered: stage.hovered() == Some(button),
        };
        match button {
            ToolbarButton::Ink(ink) => ink_dot(ops, rect, ink.color(), look.active, scale, palette),
            ToolbarButton::Brush(brush) => brush_button(ops, rect, brush, &look, scale, palette),
            _ => icon_button(ops, button, rect, &look, scale, palette),
        }
    }
}

/// 面板：几层外扩下移的淡黑圆角块近似 `shadow-lg`，再画底和 1px 边（边框在块里面，border-box）。
fn panel(ops: &mut Vec<DrawOp>, rect: RectF, scale: f32, palette: &Palette) {
    let radius = css_to_px(PANEL_RADIUS_CSS_PX, scale);
    let spread = css_to_px(SHADOW_SPREAD_CSS_PX, scale);
    let lowered = RectF {
        y: rect.y + css_to_px(SHADOW_OFFSET_Y_CSS_PX, scale),
        ..rect
    };
    for layer in (1..=SHADOW_LAYERS).rev() {
        let grow = spread * f32::from(layer);
        ops.push(DrawOp::RoundedRect {
            rect: lowered.inflate(grow),
            radius: radius + grow,
            fill: SHADOW_COLOR,
            stroke: None,
        });
    }
    let border = css_to_px(PANEL_BORDER_CSS_PX, scale);
    ops.push(DrawOp::RoundedRect {
        rect: rect.inflate(-border / 2.0),
        radius: radius - border / 2.0,
        fill: palette.surface_overlay,
        stroke: Some((palette.line, border)),
    });
}

fn icon_for(button: ToolbarButton) -> Option<Icon> {
    match button {
        ToolbarButton::Tool(tool) => Some(Icon::Tool(tool)),
        ToolbarButton::Undo => Some(Icon::Undo),
        ToolbarButton::Cancel => Some(Icon::Cancel),
        ToolbarButton::Done => Some(Icon::Done),
        ToolbarButton::Ink(_) | ToolbarButton::Brush(_) => None,
    }
}

fn icon_button(
    ops: &mut Vec<DrawOp>,
    button: ToolbarButton,
    rect: RectF,
    look: &Look,
    scale: f32,
    palette: &Palette,
) {
    let Some(icon) = icon_for(button) else {
        return;
    };
    let fade = look.opacity();
    if let Some(fill) = look.background(palette) {
        ops.push(DrawOp::RoundedRect {
            rect,
            radius: css_to_px(BUTTON_RADIUS_CSS_PX, scale),
            fill: fill.faded(fade),
            stroke: None,
        });
    }
    let color = match button {
        ToolbarButton::Cancel => palette.danger,
        ToolbarButton::Done => palette.success,
        _ if look.active => palette.brand,
        _ => palette.fg_muted,
    };
    let size = css_to_px(ICON_CSS_PX, scale);
    let bounds = RectF {
        x: rect.x + (rect.width - size) / 2.0,
        y: rect.y + (rect.height - size) / 2.0,
        width: size,
        height: size,
    };
    ops.extend(icon_ops(icon, bounds, color.faded(fade)));
}

/// 颜色圆点；当前色外面一圈 `ring-2 ring-offset-2`（偏移那圈是面板底色，不用画）。
fn ink_dot(
    ops: &mut Vec<DrawOp>,
    rect: RectF,
    color: Color,
    active: bool,
    scale: f32,
    palette: &Palette,
) {
    let center = (rect.x + rect.width / 2.0, rect.y + rect.height / 2.0);
    let radius = rect.width / 2.0;
    ops.push(DrawOp::Circle {
        center,
        radius,
        fill: Some(color),
        stroke: None,
    });
    if active {
        let ring = css_to_px(INK_RING_CSS_PX, scale);
        ops.push(DrawOp::Circle {
            center,
            radius: radius + css_to_px(INK_RING_OFFSET_CSS_PX, scale) + ring / 2.0,
            fill: None,
            stroke: Some((palette.brand, ring)),
        });
    }
}

/// 笔触档按钮：`rounded-md`，中间一个当前文字色的实心圆点，直径按档位。
fn brush_button(
    ops: &mut Vec<DrawOp>,
    rect: RectF,
    brush: Brush,
    look: &Look,
    scale: f32,
    palette: &Palette,
) {
    if let Some(fill) = look.background(palette) {
        ops.push(DrawOp::RoundedRect {
            rect,
            radius: css_to_px(BRUSH_BUTTON_RADIUS_CSS_PX, scale),
            fill,
            stroke: None,
        });
    }
    let color = if look.active {
        palette.brand
    } else {
        palette.fg_muted
    };
    ops.push(DrawOp::Circle {
        center: (rect.x + rect.width / 2.0, rect.y + rect.height / 2.0),
        radius: css_to_px(brush.dot_css(), scale) / 2.0,
        fill: Some(color),
        stroke: None,
    });
}

/// 悬停提示（按钮的 `title`）：按钮下方居中，下面放不下翻到上方，左右不出屏。
pub(super) fn tooltip(ops: &mut Vec<DrawOp>, stage: &Stage, screen: usize, ctx: &SceneContext<'_>) {
    let (Some(button), Some(layout), Some(info)) = (
        stage.tooltip(),
        stage.toolbar_on(screen),
        stage.screen(screen),
    ) else {
        return;
    };
    let Some(&(_, anchor)) = layout
        .buttons
        .iter()
        .find(|(candidate, _)| *candidate == button)
    else {
        return;
    };
    let scale = info.scale;
    let text = i18n::text(ctx.locale, button.label_key(), &[]);
    let size = chip_size(&text, scale, ctx);
    let gap = css_to_px(TOOLTIP_GAP_CSS_PX, scale);
    let (width, height) = (info.size.width as f32, info.size.height as f32);
    let below = anchor.y + anchor.height + gap;
    let y = if below + size.height <= height {
        below
    } else {
        anchor.y - gap - size.height
    };
    let x = clamp(
        anchor.x + (anchor.width - size.width) / 2.0,
        0.0,
        width - size.width,
    );
    let rect = RectF {
        x,
        y,
        width: size.width,
        height: size.height,
    };
    push_chip(ops, text, rect, scale, ctx);
}
