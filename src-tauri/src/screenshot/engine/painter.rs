//! 绘制指令：[`super::scene`] 把状态翻成一串 [`DrawOp`]，平台层按顺序画出来。
//! 屏上预览和离屏导出用同一套指令，保证导出的像素和看到的一致。

use super::geometry::{Rect, RectF};

/// sRGB 颜色，`a` 为 0..=1 的不透明度（和 CSS `rgba()` 一致）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Color {
    pub(crate) r: u8,
    pub(crate) g: u8,
    pub(crate) b: u8,
    pub(crate) a: f32,
}

impl Color {
    pub(crate) const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 1.0 }
    }

    pub(crate) const fn rgba(r: u8, g: u8, b: u8, a: f32) -> Self {
        Self { r, g, b, a }
    }

    /// 不透明度再乘 `factor`（CSS 的 `opacity`，禁用按钮用）。
    pub(crate) fn faded(self, factor: f32) -> Self {
        Self {
            a: self.a * factor,
            ..self
        }
    }
}

/// 一段路径：直线或圆弧到 `(x, y)`。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Segment {
    Line {
        x: f32,
        y: f32,
    },
    /// 不超过半圈的圆弧；`clockwise` 按屏幕坐标（y 向下）看，和 SVG 的 sweep-flag=1 一致。
    Arc {
        x: f32,
        y: f32,
        radius: f32,
        clockwise: bool,
    },
}

/// 一条连续的线（开口或闭合）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Figure {
    pub(crate) start: (f32, f32),
    pub(crate) segments: Vec<Segment>,
    pub(crate) closed: bool,
}

/// 线的样式。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LineStyle {
    /// 圆头圆角（Canvas 的 `lineCap/lineJoin = round`）；否则平头尖角。
    pub(crate) round: bool,
    /// 虚线：实段、空段长度（和坐标同单位）。
    pub(crate) dash: Option<(f32, f32)>,
}

/// 标注与图标用的圆头实线。
pub(crate) const ROUND_LINE: LineStyle = LineStyle {
    round: true,
    dash: None,
};

/// 一条绘制指令。坐标是本屏（导出时是导出画布）的物理像素。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum DrawOp {
    /// 把冻结帧的 `src` 按 1:1 最近邻画到 `dst`（宽高必须相同，不做缩放）。
    FrozenFrame {
        src: Rect,
        dst: Rect,
    },
    FillRect {
        rect: RectF,
        color: Color,
    },
    /// 描边居中压在 `rect` 的边上（和 Direct2D / Cairo 一致）。
    StrokeRect {
        rect: RectF,
        width: f32,
        color: Color,
    },
    RoundedRect {
        rect: RectF,
        radius: f32,
        fill: Color,
        /// 描边（颜色、线宽），描边居中压在边上。
        stroke: Option<(Color, f32)>,
    },
    /// 单行文字，在 `rect` 里水平、垂直居中。
    Text {
        text: String,
        rect: RectF,
        size: f32,
        weight: u16,
        color: Color,
    },
    /// 描一组线（矩形 / 箭头标注、图标、虚线框），描边居中压在线上。
    Path {
        figures: Vec<Figure>,
        width: f32,
        color: Color,
        style: LineStyle,
    },
    /// 圆：可填充、可描边（颜色、线宽）。
    Circle {
        center: (f32, f32),
        radius: f32,
        fill: Option<Color>,
        stroke: Option<(Color, f32)>,
    },
    /// 把冻结帧的 `src` 最近邻放大画到 `dst`（放大镜）。
    ZoomedFrame {
        src: Rect,
        dst: RectF,
    },
    /// 之后的指令只画在 `rect` 里（像素边界不做抗锯齿），直到配对的 [`DrawOp::PopClip`]。
    PushClip {
        rect: RectF,
    },
    PopClip,
}

/// 量文字：场景要按文字宽度摆标签。平台层用自己的排版引擎实现（Windows 是 DirectWrite）。
pub(crate) trait TextMeasure {
    /// 单行文字的排版宽度（物理像素）。
    fn text_width(&self, text: &str, size: f32, weight: u16) -> f32;
}
