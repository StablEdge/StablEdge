//! 工具条布局与命中（照 0.4.6 `OverlayToolbar.tsx`）：主条「5 个工具 | 撤销 | 取消 完成」，
//! 选中矩形 / 箭头 / 文字时下面多一行颜色，选中涂抹马赛克时多一行笔触；两行左对齐。
//! 整块（主条 + 下面一行）按 [`place_toolbar`] 贴着选区摆，左上角取整到像素，图标边缘不发虚。

use super::constants::{css_to_px, TOOLBAR_GAP_CSS_PX};
use super::geometry::{place_toolbar, Point, Rect, RectF, Size, SizeF};
use super::i18n::{KEY_CANCEL, KEY_DONE, KEY_UNDO};
use super::layout_constants::{
    BRUSH_BUTTON_CSS_PX, BRUSH_ROW_PAD_X_CSS_PX, BRUSH_ROW_PAD_Y_CSS_PX, BUTTON_CSS_PX,
    BUTTON_GAP_CSS_PX, INK_DOT_CSS_PX, INK_DOT_GAP_CSS_PX, INK_ROW_PAD_X_CSS_PX,
    INK_ROW_PAD_Y_CSS_PX, PANEL_BORDER_CSS_PX, PANEL_PAD_CSS_PX, ROW_GAP_CSS_PX,
    SEPARATOR_HEIGHT_CSS_PX, SEPARATOR_MARGIN_CSS_PX, SEPARATOR_WIDTH_CSS_PX,
};
use super::tools::{Brush, Ink, Tool};

/// 工具条上能点的东西。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolbarButton {
    Tool(Tool),
    Undo,
    Cancel,
    Done,
    Ink(Ink),
    Brush(Brush),
}

impl ToolbarButton {
    /// 悬停提示与读屏用的按钮名。
    pub(crate) fn label_key(self) -> &'static str {
        match self {
            ToolbarButton::Tool(tool) => tool.label_key(),
            ToolbarButton::Undo => KEY_UNDO,
            ToolbarButton::Cancel => KEY_CANCEL,
            ToolbarButton::Done => KEY_DONE,
            ToolbarButton::Ink(ink) => ink.label_key(),
            ToolbarButton::Brush(brush) => brush.label_key(),
        }
    }

    /// 全部按钮，下标就是稳定编号（读屏的元素编号、窗口消息里传按钮都用它）：「5 个工具、撤销、取消、
    /// 完成、4 种颜色、3 档笔触」，和下面那一行换成哪种无关。加按钮时这张表和测试一起改。
    pub(crate) const ALL: [ToolbarButton; 15] = [
        ToolbarButton::Tool(Tool::Rect),
        ToolbarButton::Tool(Tool::Arrow),
        ToolbarButton::Tool(Tool::Text),
        ToolbarButton::Tool(Tool::Mosaic),
        ToolbarButton::Tool(Tool::MosaicBox),
        ToolbarButton::Undo,
        ToolbarButton::Cancel,
        ToolbarButton::Done,
        ToolbarButton::Ink(Ink::Red),
        ToolbarButton::Ink(Ink::Yellow),
        ToolbarButton::Ink(Ink::Blue),
        ToolbarButton::Ink(Ink::Green),
        ToolbarButton::Brush(Brush::Small),
        ToolbarButton::Brush(Brush::Medium),
        ToolbarButton::Brush(Brush::Large),
    ];

    /// 稳定编号（[`Self::ALL`] 里的下标）。表里一定有（测试保证），找不到不会发生。
    pub(crate) fn ordinal(self) -> usize {
        Self::ALL
            .iter()
            .position(|&button| button == self)
            .unwrap_or(Self::ALL.len())
    }

    /// 编号转回按钮；越界（不是本程序发的消息）时为 `None`。
    pub(crate) fn from_ordinal(ordinal: usize) -> Option<Self> {
        Self::ALL.get(ordinal).copied()
    }
}

/// 主条上的一项：按钮，或按钮组之间的分隔线。
enum Slot {
    Button(ToolbarButton),
    Separator,
}

const MAIN_SLOTS: [Slot; 10] = [
    Slot::Button(ToolbarButton::Tool(Tool::Rect)),
    Slot::Button(ToolbarButton::Tool(Tool::Arrow)),
    Slot::Button(ToolbarButton::Tool(Tool::Text)),
    Slot::Button(ToolbarButton::Tool(Tool::Mosaic)),
    Slot::Button(ToolbarButton::Tool(Tool::MosaicBox)),
    Slot::Separator,
    Slot::Button(ToolbarButton::Undo),
    Slot::Separator,
    Slot::Button(ToolbarButton::Cancel),
    Slot::Button(ToolbarButton::Done),
];

/// 下面那一行是哪种。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RowKind {
    Ink,
    Brush,
}

/// 摆好的工具条（本屏物理像素）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ToolbarLayout {
    /// 整块外框：落在这里的按下都归工具条（两行之间的空隙也算，和网页里外层容器吃掉点击一致）。
    pub(crate) bounds: RectF,
    pub(crate) panel: RectF,
    pub(crate) row: Option<(RowKind, RectF)>,
    pub(crate) buttons: Vec<(ToolbarButton, RectF)>,
    pub(crate) separators: Vec<RectF>,
}

impl ToolbarLayout {
    pub(crate) fn contains(&self, point: Point) -> bool {
        contains(self.bounds, point)
    }

    pub(crate) fn hit(&self, point: Point) -> Option<ToolbarButton> {
        self.buttons
            .iter()
            .find(|(_, rect)| contains(*rect, point))
            .map(|(button, _)| *button)
    }
}

fn contains(rect: RectF, point: Point) -> bool {
    let (x, y) = (point.x as f32, point.y as f32);
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

fn shifted(rect: RectF, dx: f32, dy: f32) -> RectF {
    RectF {
        x: rect.x + dx,
        y: rect.y + dy,
        ..rect
    }
}

/// 一排等大的按钮，从 `(x, y)` 起每隔 `pitch` 一个。
fn button_row(
    buttons: impl Iterator<Item = ToolbarButton>,
    (x, y): (f32, f32),
    size: f32,
    pitch: f32,
) -> Vec<(ToolbarButton, RectF)> {
    buttons
        .enumerate()
        .map(|(index, button)| {
            let rect = RectF {
                x: x + index as f32 * pitch,
                y,
                width: size,
                height: size,
            };
            (button, rect)
        })
        .collect()
}

/// 按选区、当前工具和本屏缩放摆工具条。
pub(crate) fn layout(
    selection: Rect,
    tool: Option<Tool>,
    scale: f32,
    viewport: Size,
) -> ToolbarLayout {
    let px = |css: f32| css_to_px(css, scale);
    let (border, pad, button, gap) = (
        px(PANEL_BORDER_CSS_PX),
        px(PANEL_PAD_CSS_PX),
        px(BUTTON_CSS_PX),
        px(BUTTON_GAP_CSS_PX),
    );
    let top = border + pad;
    let mut x = top;
    let mut buttons = Vec::new();
    let mut separators = Vec::new();
    for (index, slot) in MAIN_SLOTS.iter().enumerate() {
        if index > 0 {
            x += gap;
        }
        match slot {
            Slot::Button(kind) => {
                let rect = RectF {
                    x,
                    y: top,
                    width: button,
                    height: button,
                };
                buttons.push((*kind, rect));
                x += button;
            }
            Slot::Separator => {
                let (margin, height) = (px(SEPARATOR_MARGIN_CSS_PX), px(SEPARATOR_HEIGHT_CSS_PX));
                let width = px(SEPARATOR_WIDTH_CSS_PX);
                separators.push(RectF {
                    x: x + margin,
                    y: top + (button - height) / 2.0,
                    width,
                    height,
                });
                x += margin * 2.0 + width;
            }
        }
    }
    let panel = RectF {
        x: 0.0,
        y: 0.0,
        width: x + pad + border,
        height: top * 2.0 + button,
    };
    let row_y = panel.height + px(ROW_GAP_CSS_PX);
    let row = match tool {
        Some(tool) if tool.takes_ink() => {
            let (pad_x, pad_y, dot) = (
                px(INK_ROW_PAD_X_CSS_PX),
                px(INK_ROW_PAD_Y_CSS_PX),
                px(INK_DOT_CSS_PX),
            );
            let pitch = dot + px(INK_DOT_GAP_CSS_PX);
            let count = Ink::ALL.len() as f32;
            let start = (border + pad_x, row_y + border + pad_y);
            let inks = Ink::ALL.into_iter().map(ToolbarButton::Ink);
            buttons.extend(button_row(inks, start, dot, pitch));
            let rect = RectF {
                x: 0.0,
                y: row_y,
                width: (border + pad_x) * 2.0 + pitch * count - (pitch - dot),
                height: (border + pad_y) * 2.0 + dot,
            };
            Some((RowKind::Ink, rect))
        }
        Some(Tool::Mosaic) => {
            let (pad_x, pad_y, size) = (
                px(BRUSH_ROW_PAD_X_CSS_PX),
                px(BRUSH_ROW_PAD_Y_CSS_PX),
                px(BRUSH_BUTTON_CSS_PX),
            );
            let pitch = size + gap;
            let count = Brush::ALL.len() as f32;
            let start = (border + pad_x, row_y + border + pad_y);
            let brushes = Brush::ALL.into_iter().map(ToolbarButton::Brush);
            buttons.extend(button_row(brushes, start, size, pitch));
            let rect = RectF {
                x: 0.0,
                y: row_y,
                width: (border + pad_x) * 2.0 + pitch * count - gap,
                height: (border + pad_y) * 2.0 + size,
            };
            Some((RowKind::Brush, rect))
        }
        _ => None,
    };
    let block = SizeF {
        width: row.map_or(panel.width, |(_, rect)| panel.width.max(rect.width)),
        height: row.map_or(panel.height, |(_, rect)| rect.y + rect.height),
    };
    let viewport = SizeF {
        width: viewport.width as f32,
        height: viewport.height as f32,
    };
    let (x, y, _) = place_toolbar(selection.to_f(), block, viewport, px(TOOLBAR_GAP_CSS_PX));
    let (dx, dy) = (x.round(), y.round());
    ToolbarLayout {
        bounds: RectF {
            x: dx,
            y: dy,
            width: block.width,
            height: block.height,
        },
        panel: shifted(panel, dx, dy),
        row: row.map(|(kind, rect)| (kind, shifted(rect, dx, dy))),
        buttons: buttons
            .into_iter()
            .map(|(button, rect)| (button, shifted(rect, dx, dy)))
            .collect(),
        separators: separators
            .into_iter()
            .map(|rect| shifted(rect, dx, dy))
            .collect(),
    }
}

#[cfg(test)]
#[path = "toolbar_tests.rs"]
mod tests;
