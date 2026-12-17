//! 覆盖层的具名常量，数值与 0.4.6 前端（`screenshot-overlay/constants.ts` 和 Tailwind 类名）一致。
//!
//! 带 `_CSS_PX` 后缀的是 CSS 像素，画到屏上时乘本屏缩放（[`css_to_px`]）。工具条、提示、放大镜的
//! 摆放尺寸见 [`super::layout_constants`]。

use super::painter::Color;

/// 拖动多少 CSS 像素以内算「点了一下」，不生成选区。
pub(crate) const CLICK_SLOP_CSS_PX: f32 = 3.0;

/// 选区手柄边长与命中半径（CSS 像素）。
pub(crate) const HANDLE_SIZE_CSS_PX: f32 = 8.0;
pub(crate) const HANDLE_HIT_CSS_PX: f32 = 7.0;
/// 手柄圆角（`rounded-sm`）与描边（`border`）。
pub(crate) const HANDLE_RADIUS_CSS_PX: f32 = 2.0;
pub(crate) const HANDLE_BORDER_CSS_PX: f32 = 1.0;

/// 选区描边（`ring-1`：画在选区外侧）。
pub(crate) const SELECTION_RING_CSS_PX: f32 = 1.0;

/// 工具条、尺寸标签与选区之间的间距。
pub(crate) const TOOLBAR_GAP_CSS_PX: f32 = 8.0;
pub(crate) const SIZE_LABEL_GAP_CSS_PX: f32 = 4.0;

/// 尺寸标签：`text-micro`（11px，行高 +5）、`px-1.5 py-0.5`、`rounded`。
pub(crate) const SIZE_LABEL_FONT_CSS_PX: f32 = 11.0;
pub(crate) const SIZE_LABEL_LINE_CSS_PX: f32 = 16.0;
pub(crate) const SIZE_LABEL_PAD_X_CSS_PX: f32 = 6.0;
pub(crate) const SIZE_LABEL_PAD_Y_CSS_PX: f32 = 2.0;
pub(crate) const SIZE_LABEL_RADIUS_CSS_PX: f32 = 4.0;

/// 顶部提示：`top-4`、`text-caption`（12px，行高 +6）、`px-3 py-1`、`rounded-full`。
pub(crate) const HINT_TOP_CSS_PX: f32 = 16.0;
pub(crate) const HINT_FONT_CSS_PX: f32 = 12.0;
pub(crate) const HINT_LINE_CSS_PX: f32 = 18.0;
pub(crate) const HINT_PAD_X_CSS_PX: f32 = 12.0;
pub(crate) const HINT_PAD_Y_CSS_PX: f32 = 4.0;

/// 界面文字的字重（正文 400）。
pub(crate) const FONT_WEIGHT_REGULAR: u16 = 400;

/// 矩形与箭头的线宽（CSS 像素，固定一档）。
pub(crate) const STROKE_WIDTH_CSS_PX: f32 = 3.0;
/// 箭头两翼长度 = 线宽 × 该倍数；两翼与杆的夹角（弧度）。
pub(crate) const ARROW_HEAD_LENGTH_RATIO: f32 = 5.0;
pub(crate) const ARROW_HEAD_ANGLE_RAD: f32 = std::f32::consts::PI / 7.0;
/// 矩形宽高、箭头长度小于这个物理像素数时丢弃（误点）。
pub(crate) const MIN_SHAPE_PX: i32 = 4;

/// 文字标注：字号（CSS 像素）、字重、行高倍数，输入中和落定后用同一组值，落定前后位置不变。
pub(crate) const TEXT_FONT_CSS_PX: f32 = 18.0;
pub(crate) const TEXT_FONT_WEIGHT: u16 = 600;
pub(crate) const TEXT_LINE_HEIGHT: f32 = 1.25;
/// 输入中的文字框：最小宽度（`min-w-8`）、主题色虚线外框线宽与虚线段长、插入点宽（CSS 像素）。
pub(crate) const TEXT_MIN_WIDTH_CSS_PX: f32 = 32.0;
pub(crate) const TEXT_OUTLINE_CSS_PX: f32 = 1.0;
pub(crate) const TEXT_OUTLINE_DASH_CSS_PX: f32 = 3.0;
pub(crate) const TEXT_CARET_CSS_PX: f32 = 1.0;

/// 马赛克格子边长（物理像素），按整屏网格对齐，每格取原图该格的平均色。
pub(crate) const MOSAIC_BLOCK_PX: i32 = 12;
/// 框选马赛克拖动中的虚线框：线宽、虚线段长（CSS 像素）；画在冻结帧上，固定白色。
pub(crate) const MOSAIC_BOX_OUTLINE_CSS_PX: f32 = 1.5;
pub(crate) const MOSAIC_BOX_DASH_CSS_PX: f32 = 6.0;
pub(crate) const MOSAIC_BOX_OUTLINE: Color = Color::rgb(0xff, 0xff, 0xff);

/// 标注颜色：画进截图的内容色，不随应用主题变，所以是固定色值而不是主题 token。
pub(crate) const INK_RED: Color = Color::rgb(0xef, 0x44, 0x44);
pub(crate) const INK_YELLOW: Color = Color::rgb(0xf5, 0x9e, 0x0b);
pub(crate) const INK_BLUE: Color = Color::rgb(0x3b, 0x82, 0xf6);
pub(crate) const INK_GREEN: Color = Color::rgb(0x22, 0xc5, 0x5e);

/// 涂抹马赛克三档笔触：画笔直径、工具条上示意圆点的直径（CSS 像素）。
pub(crate) const BRUSH_SMALL_CSS_PX: f32 = 16.0;
pub(crate) const BRUSH_MEDIUM_CSS_PX: f32 = 28.0;
pub(crate) const BRUSH_LARGE_CSS_PX: f32 = 48.0;
pub(crate) const BRUSH_SMALL_DOT_CSS_PX: f32 = 6.0;
pub(crate) const BRUSH_MEDIUM_DOT_CSS_PX: f32 = 10.0;
pub(crate) const BRUSH_LARGE_DOT_CSS_PX: f32 = 15.0;
/// 笔触档存进偏好 `screenshot.mosaic_brush` 的取值。
pub(crate) const BRUSH_PREF_SMALL: &str = "small";
pub(crate) const BRUSH_PREF_MEDIUM: &str = "medium";
pub(crate) const BRUSH_PREF_LARGE: &str = "large";

/// CSS 像素 → 本屏物理像素。
pub(crate) fn css_to_px(css: f32, scale: f32) -> f32 {
    css * scale
}
