//! 工具条、悬停提示、放大镜、吸附高亮的摆放尺寸（CSS 像素），数值照 0.4.6 `OverlayToolbar.tsx`
//! 的 Tailwind 类名（border-box：边框和内边距都算在块的尺寸里）。

use super::painter::Color;

/// 面板：`rounded-xl border p-1`。
pub(crate) const PANEL_RADIUS_CSS_PX: f32 = 12.0;
pub(crate) const PANEL_BORDER_CSS_PX: f32 = 1.0;
pub(crate) const PANEL_PAD_CSS_PX: f32 = 4.0;

/// 工具按钮：`h-8 w-8 rounded-lg`，按钮之间 `gap-0.5`。
pub(crate) const BUTTON_CSS_PX: f32 = 32.0;
pub(crate) const BUTTON_RADIUS_CSS_PX: f32 = 8.0;
pub(crate) const BUTTON_GAP_CSS_PX: f32 = 2.0;

/// 图标：图标位 `lg` 档 18px；lucide 按 24 格网画、线宽 2 格（随尺寸等比缩放）。
pub(crate) const ICON_CSS_PX: f32 = 18.0;
pub(crate) const ICON_GRID: f32 = 24.0;
pub(crate) const ICON_STROKE_GRID: f32 = 2.0;

/// 分隔线：`mx-1 h-4 w-px`。
pub(crate) const SEPARATOR_MARGIN_CSS_PX: f32 = 4.0;
pub(crate) const SEPARATOR_WIDTH_CSS_PX: f32 = 1.0;
pub(crate) const SEPARATOR_HEIGHT_CSS_PX: f32 = 16.0;

/// 主条与下面一行（颜色或笔触）之间：`gap-1.5`。
pub(crate) const ROW_GAP_CSS_PX: f32 = 6.0;

/// 颜色行：`px-2 py-1.5 gap-2`，圆点 `h-3.5 w-3.5`，选中 `ring-2 ring-offset-2`。
pub(crate) const INK_ROW_PAD_X_CSS_PX: f32 = 8.0;
pub(crate) const INK_ROW_PAD_Y_CSS_PX: f32 = 6.0;
pub(crate) const INK_DOT_CSS_PX: f32 = 14.0;
pub(crate) const INK_DOT_GAP_CSS_PX: f32 = 8.0;
pub(crate) const INK_RING_CSS_PX: f32 = 2.0;
pub(crate) const INK_RING_OFFSET_CSS_PX: f32 = 2.0;

/// 笔触行：`px-1.5 py-1 gap-0.5`，按钮 `h-7 w-7 rounded-md`。
pub(crate) const BRUSH_ROW_PAD_X_CSS_PX: f32 = 6.0;
pub(crate) const BRUSH_ROW_PAD_Y_CSS_PX: f32 = 4.0;
pub(crate) const BRUSH_BUTTON_CSS_PX: f32 = 28.0;
pub(crate) const BRUSH_BUTTON_RADIUS_CSS_PX: f32 = 6.0;

/// 禁用按钮：`disabled:opacity-40`。
pub(crate) const DISABLED_OPACITY: f32 = 0.4;

/// `shadow-lg` 的近似：渲染目标没有模糊阴影，用几层逐层外扩、整体下移的淡黑圆角块叠出来。
pub(crate) const SHADOW_LAYERS: u8 = 3;
pub(crate) const SHADOW_SPREAD_CSS_PX: f32 = 2.0;
pub(crate) const SHADOW_OFFSET_Y_CSS_PX: f32 = 4.0;
pub(crate) const SHADOW_COLOR: Color = Color::rgba(0, 0, 0, 0.05);

/// 悬停提示（对应按钮的 `title`）：停多久出现、离按钮多远。外观同尺寸标签。
pub(crate) const TOOLTIP_DELAY_MS: u32 = 500;
pub(crate) const TOOLTIP_GAP_CSS_PX: f32 = 6.0;

/// 放大镜：以光标为中心取 15×15 物理像素，最近邻放大到 120×120 CSS 像素（每像素 8 倍）。
pub(crate) const MAGNIFIER_SAMPLE_PX: i32 = 15;
pub(crate) const MAGNIFIER_LENS_CSS_PX: f32 = 120.0;
/// 放在光标右下方多远；碰到屏边翻到另一侧。
pub(crate) const MAGNIFIER_OFFSET_CSS_PX: f32 = 20.0;
/// 外框（`line` 色）与中心十字（`brand` 色、半透明）。
pub(crate) const MAGNIFIER_BORDER_CSS_PX: f32 = 1.0;
pub(crate) const MAGNIFIER_CROSS_ALPHA: f32 = 0.35;
/// 放大镜底色（取样框伸出屏外的那部分）。
pub(crate) const MAGNIFIER_BACKDROP: Color = Color::rgb(0, 0, 0);
/// 信息条：在放大镜下方多远、几行（坐标、颜色、提示）。
pub(crate) const MAGNIFIER_BAR_GAP_CSS_PX: f32 = 4.0;
pub(crate) const MAGNIFIER_BAR_LINES: u8 = 3;
/// 按 C 复制颜色后，「已复制」显示多久。
pub(crate) const COPIED_FLASH_MS: u32 = 1200;

/// 窗口吸附的悬停高亮：`brand` 色描边。
pub(crate) const SNAP_RING_CSS_PX: f32 = 2.0;
