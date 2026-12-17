//! 标注工具、标注颜色、涂抹马赛克笔触档（移植 `constants.ts` 的工具表与 `stageModel.ts` 的
//! `startAnnotation` / `strokeWidthPx`、`brushPreference.ts` 的档位换算）。

use super::annotation::Annotation;
use super::constants::{
    BRUSH_LARGE_CSS_PX, BRUSH_LARGE_DOT_CSS_PX, BRUSH_MEDIUM_CSS_PX, BRUSH_MEDIUM_DOT_CSS_PX,
    BRUSH_PREF_LARGE, BRUSH_PREF_MEDIUM, BRUSH_PREF_SMALL, BRUSH_SMALL_CSS_PX,
    BRUSH_SMALL_DOT_CSS_PX, INK_BLUE, INK_GREEN, INK_RED, INK_YELLOW, STROKE_WIDTH_CSS_PX,
    TEXT_FONT_CSS_PX,
};
use super::geometry::Point;
use super::i18n::{
    KEY_BRUSH_LARGE, KEY_BRUSH_MEDIUM, KEY_BRUSH_SMALL, KEY_INK_BLUE, KEY_INK_GREEN, KEY_INK_RED,
    KEY_INK_YELLOW, KEY_TOOL_ARROW, KEY_TOOL_MOSAIC, KEY_TOOL_MOSAIC_BOX, KEY_TOOL_RECT,
    KEY_TOOL_TEXT,
};
use super::painter::Color;

/// 物理像素尺寸至少 1（极小缩放下也要画得出来）。
const MIN_PX: f32 = 1.0;

/// 标注工具，顺序就是工具条上按钮的顺序。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Tool {
    Rect,
    Arrow,
    Text,
    /// 涂抹马赛克：圆形笔刷沿拖动轨迹打码。
    Mosaic,
    /// 框选马赛克：拖出矩形，框内整块打码。
    MosaicBox,
}

impl Tool {
    /// 全部工具（测试核对按钮表、颜色规则用；界面按 `ToolbarButton::ALL` 排）。
    #[cfg(test)]
    pub(crate) const ALL: [Tool; 5] = [
        Tool::Rect,
        Tool::Arrow,
        Tool::Text,
        Tool::Mosaic,
        Tool::MosaicBox,
    ];

    /// 选中时工具条下面出颜色行（马赛克取原图颜色，不用选）。
    pub(crate) fn takes_ink(self) -> bool {
        matches!(self, Tool::Rect | Tool::Arrow | Tool::Text)
    }

    pub(crate) fn label_key(self) -> &'static str {
        match self {
            Tool::Rect => KEY_TOOL_RECT,
            Tool::Arrow => KEY_TOOL_ARROW,
            Tool::Text => KEY_TOOL_TEXT,
            Tool::Mosaic => KEY_TOOL_MOSAIC,
            Tool::MosaicBox => KEY_TOOL_MOSAIC_BOX,
        }
    }
}

/// 标注颜色（画进图里的内容色，不随主题）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Ink {
    #[default]
    Red,
    Yellow,
    Blue,
    Green,
}

impl Ink {
    pub(crate) const ALL: [Ink; 4] = [Ink::Red, Ink::Yellow, Ink::Blue, Ink::Green];

    pub(crate) fn color(self) -> Color {
        match self {
            Ink::Red => INK_RED,
            Ink::Yellow => INK_YELLOW,
            Ink::Blue => INK_BLUE,
            Ink::Green => INK_GREEN,
        }
    }

    pub(crate) fn label_key(self) -> &'static str {
        match self {
            Ink::Red => KEY_INK_RED,
            Ink::Yellow => KEY_INK_YELLOW,
            Ink::Blue => KEY_INK_BLUE,
            Ink::Green => KEY_INK_GREEN,
        }
    }
}

/// 涂抹马赛克的笔触档；没记过或记的值不认识时用中档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Brush {
    Small,
    #[default]
    Medium,
    Large,
}

impl Brush {
    pub(crate) const ALL: [Brush; 3] = [Brush::Small, Brush::Medium, Brush::Large];

    /// 画笔直径（CSS 像素）。
    pub(crate) fn diameter_css(self) -> f32 {
        match self {
            Brush::Small => BRUSH_SMALL_CSS_PX,
            Brush::Medium => BRUSH_MEDIUM_CSS_PX,
            Brush::Large => BRUSH_LARGE_CSS_PX,
        }
    }

    /// 工具条上示意圆点的直径（CSS 像素）。
    pub(crate) fn dot_css(self) -> f32 {
        match self {
            Brush::Small => BRUSH_SMALL_DOT_CSS_PX,
            Brush::Medium => BRUSH_MEDIUM_DOT_CSS_PX,
            Brush::Large => BRUSH_LARGE_DOT_CSS_PX,
        }
    }

    pub(crate) fn label_key(self) -> &'static str {
        match self {
            Brush::Small => KEY_BRUSH_SMALL,
            Brush::Medium => KEY_BRUSH_MEDIUM,
            Brush::Large => KEY_BRUSH_LARGE,
        }
    }

    /// 存进偏好的取值。
    pub(crate) fn pref(self) -> &'static str {
        match self {
            Brush::Small => BRUSH_PREF_SMALL,
            Brush::Medium => BRUSH_PREF_MEDIUM,
            Brush::Large => BRUSH_PREF_LARGE,
        }
    }

    /// 偏好里读出的值 → 档位；不认识的值当没记过。
    pub(crate) fn from_pref(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|brush| brush.pref() == value)
    }
}

/// CSS 尺寸按本屏缩放换成整数物理像素，至少 1。
fn css_px_round(css: f32, scale: f32) -> i32 {
    (css * scale).round().max(MIN_PX) as i32
}

/// 矩形 / 箭头线宽（物理像素）。
pub(crate) fn stroke_width_px(scale: f32) -> i32 {
    css_px_round(STROKE_WIDTH_CSS_PX, scale)
}

/// 文字字号（物理像素），落字时存进标注。
pub(crate) fn text_font_px(scale: f32) -> i32 {
    css_px_round(TEXT_FONT_CSS_PX, scale)
}

/// 涂抹马赛克画笔直径（物理像素）。
pub(crate) fn brush_px(brush: Brush, scale: f32) -> i32 {
    css_px_round(brush.diameter_css(), scale)
}

/// 按工具在 `point` 起一笔；文字不走拖动，返回 `None`。线宽、笔径落笔时就换成物理像素存进标注，
/// 预览和导出照同一份数据画。
pub(crate) fn start_annotation(
    tool: Tool,
    point: Point,
    ink: Ink,
    brush: Brush,
    scale: f32,
) -> Option<Annotation> {
    match tool {
        Tool::Rect => Some(Annotation::Rect {
            from: point,
            to: point,
            ink,
            width: stroke_width_px(scale),
        }),
        Tool::Arrow => Some(Annotation::Arrow {
            from: point,
            to: point,
            ink,
            width: stroke_width_px(scale),
        }),
        Tool::Mosaic => Some(Annotation::Mosaic {
            points: vec![point],
            brush: brush_px(brush, scale),
        }),
        Tool::MosaicBox => Some(Annotation::MosaicBox {
            from: point,
            to: point,
        }),
        Tool::Text => None,
    }
}

#[cfg(test)]
mod tests {
    //! 移植 `stageModel.test.ts` 里线宽、起笔的用例和 `brushPreference.test.ts`。
    use super::*;

    const AT: Point = Point { x: 10, y: 20 };

    #[test]
    fn stroke_width_scales_and_never_drops_below_one() {
        assert_eq!(stroke_width_px(1.0), 3);
        assert_eq!(stroke_width_px(1.5), 5);
        assert_eq!(stroke_width_px(0.1), 1);
    }

    #[test]
    fn text_font_scales_like_the_webview_overlay() {
        // 网页版 textFontPx = max(1, round(18 × 缩放))。
        assert_eq!(text_font_px(1.0), 18);
        assert_eq!(text_font_px(1.25), 23);
        assert_eq!(text_font_px(1.5), 27);
        assert_eq!(text_font_px(0.01), 1);
    }

    #[test]
    fn starts_a_stroke_per_tool() {
        assert_eq!(
            start_annotation(Tool::Arrow, AT, Ink::Blue, Brush::Medium, 2.0),
            Some(Annotation::Arrow {
                from: AT,
                to: AT,
                ink: Ink::Blue,
                width: 6
            })
        );
        assert_eq!(
            start_annotation(Tool::Mosaic, AT, Ink::Red, Brush::Large, 1.25),
            Some(Annotation::Mosaic {
                points: vec![AT],
                brush: 60
            })
        );
        assert_eq!(
            start_annotation(Tool::Text, AT, Ink::Red, Brush::Small, 1.0),
            None
        );
    }

    #[test]
    fn brush_preference_round_trips_and_rejects_unknown_values() {
        for brush in Brush::ALL {
            assert_eq!(Brush::from_pref(brush.pref()), Some(brush));
        }
        assert_eq!(Brush::from_pref("huge"), None);
        assert_eq!(Brush::default(), Brush::Medium);
    }

    #[test]
    fn only_shape_and_text_tools_take_ink() {
        let inked: Vec<Tool> = Tool::ALL
            .into_iter()
            .filter(|tool| tool.takes_ink())
            .collect();
        assert_eq!(inked, vec![Tool::Rect, Tool::Arrow, Tool::Text]);
    }
}
