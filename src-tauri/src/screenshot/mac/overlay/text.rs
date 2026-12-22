//! 排字（AppKit 字符串绘制）：系统字体按字号字重缓存，量宽与绘制共用同一套属性，量出来的宽度
//! 就是画出来的宽度。只在主线程用；绘制要求当前有 `NSGraphicsContext`（视图的 drawRect 里、
//! 或导出时自己设的那个），且坐标系是 y 向下（翻转）的。

use std::cell::RefCell;
use std::collections::HashMap;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{
    NSAttributedStringNSStringDrawing, NSColor, NSFont, NSFontAttributeName, NSFontWeight,
    NSForegroundColorAttributeName, NSUnderlineStyleAttributeName,
};
use objc2_core_foundation::{CGFloat, CGPoint};
use objc2_foundation::{NSAttributedString, NSDictionary, NSNumber, NSString};

use crate::screenshot::engine::geometry::RectF;
use crate::screenshot::engine::painter::{Color, TextMeasure};

/// `NSUnderlineStyleSingle`：组字中的文字画单下划线（和系统输入框一致）。
const UNDERLINE_SINGLE: isize = 1;

#[derive(Default)]
pub(super) struct Text {
    /// (字号的位模式, 字重) → 字体。
    fonts: RefCell<HashMap<(u32, u16), Retained<NSFont>>>,
}

/// CSS 字重 → AppKit 字重（系统字体的九档，取 `NSFontWeight*` 常量的值）。
pub(super) fn font_weight(weight: u16) -> NSFontWeight {
    match weight {
        0..=149 => -0.8,
        150..=249 => -0.6,
        250..=349 => -0.4,
        350..=449 => 0.0,
        450..=549 => 0.23,
        550..=649 => 0.3,
        650..=749 => 0.4,
        750..=849 => 0.56,
        _ => 0.62,
    }
}

pub(super) fn ns_color(color: Color) -> Retained<NSColor> {
    let channel = |value: u8| CGFloat::from(value) / 255.0;
    NSColor::colorWithSRGBRed_green_blue_alpha(
        channel(color.r),
        channel(color.g),
        channel(color.b),
        CGFloat::from(color.a.clamp(0.0, 1.0)),
    )
}

impl Text {
    fn font(&self, size: f32, weight: u16) -> Retained<NSFont> {
        let key = (size.to_bits(), weight);
        if let Some(font) = self.fonts.borrow().get(&key) {
            return font.clone();
        }
        let font = NSFont::systemFontOfSize_weight(CGFloat::from(size), font_weight(weight));
        self.fonts.borrow_mut().insert(key, font.clone());
        font
    }

    fn string(
        &self,
        text: &str,
        size: f32,
        weight: u16,
        color: Color,
        underline: bool,
    ) -> Retained<NSAttributedString> {
        let font = self.font(size, weight);
        let color = ns_color(color);
        let underline_style = NSNumber::new_isize(UNDERLINE_SINGLE);
        // SAFETY: AppKit 导出的常量键，进程存活期间有效。
        let (font_key, color_key, underline_key) = unsafe {
            (
                NSFontAttributeName,
                NSForegroundColorAttributeName,
                NSUnderlineStyleAttributeName,
            )
        };
        let mut keys = vec![font_key, color_key];
        let mut values: Vec<&AnyObject> = vec![font.as_ref(), color.as_ref()];
        if underline {
            keys.push(underline_key);
            values.push(underline_style.as_ref());
        }
        let attributes = NSDictionary::from_slices(&keys, &values);
        // SAFETY: 属性值的类型和键对应（字体、颜色、下划线样式数值）。
        unsafe { NSAttributedString::new_with_attributes(&NSString::from_str(text), &attributes) }
    }

    /// 单行文字画在 `rect` 里水平、垂直居中（[`DrawOp::Text`] 的约定）。
    ///
    /// [`DrawOp::Text`]: crate::screenshot::engine::painter::DrawOp::Text
    pub(super) fn draw_centered(
        &self,
        text: &str,
        rect: RectF,
        size: f32,
        weight: u16,
        color: Color,
    ) {
        let string = self.string(text, size, weight, color, false);
        let measured = string.size();
        let x = f64::from(rect.x) + (f64::from(rect.width) - measured.width) / 2.0;
        let y = f64::from(rect.y) + (f64::from(rect.height) - measured.height) / 2.0;
        string.drawAtPoint(CGPoint::new(x, y));
    }

    /// 输入法组字中的文字：左端贴着 `x`，在 `line`（行框的上沿与高）里垂直居中，带下划线。
    pub(super) fn draw_marked(
        &self,
        text: &str,
        x: f32,
        line: (f32, f32),
        size: f32,
        weight: u16,
        color: Color,
    ) {
        let string = self.string(text, size, weight, color, true);
        let measured = string.size();
        let y = f64::from(line.0) + (f64::from(line.1) - measured.height) / 2.0;
        string.drawAtPoint(CGPoint::new(f64::from(x), y));
    }
}

impl TextMeasure for Text {
    fn text_width(&self, text: &str, size: f32, weight: u16) -> f32 {
        if text.is_empty() {
            return 0.0;
        }
        let string = self.string(text, size, weight, Color::rgb(0, 0, 0), false);
        string.size().width as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_weights_map_to_system_font_weights() {
        assert!(font_weight(400).abs() < f64::EPSILON);
        assert!((font_weight(600) - 0.3).abs() < f64::EPSILON);
        assert!(font_weight(700) > font_weight(600));
        assert!(font_weight(100) < 0.0);
    }

    #[test]
    fn text_widths_grow_with_the_text() {
        let text = Text::default();
        let short = text.text_width("ab", 20.0, 600);
        let long = text.text_width("abcd", 20.0, 600);
        assert!(short > 0.0 && long > short);
        assert!(text.text_width("", 20.0, 600).abs() < f32::EPSILON);
        assert!(text.text_width("中文", 20.0, 600) > 0.0);
    }
}
