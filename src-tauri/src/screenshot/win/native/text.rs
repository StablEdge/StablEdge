//! DirectWrite 排字：文字格式（按字号字重缓存）与量宽。只在覆盖层 UI 线程上用。

use std::cell::RefCell;
use std::collections::HashMap;

use windows::core::{Result, HSTRING};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, IDWriteTextFormat,
    DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL,
    DWRITE_FONT_WEIGHT, DWRITE_PARAGRAPH_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT_CENTER,
    DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_TEXT_METRICS, DWRITE_WORD_WRAPPING_NO_WRAP,
};

use super::constants::UI_FONT_FAMILY;
use crate::screenshot::engine::painter::TextMeasure;

pub(super) struct Text {
    dwrite: IDWriteFactory,
    family: HSTRING,
    /// 语言包名（如 `zh-CN`）：DirectWrite 按它挑中日韩字形。
    locale: HSTRING,
    /// (字号的位模式, 字重) → 文字格式。
    formats: RefCell<HashMap<(u32, u16), IDWriteTextFormat>>,
}

impl Text {
    pub(super) fn new(locale: &str) -> Result<Self> {
        // SAFETY: 创建共享的系统排字工厂，参数是常量；接口由 windows crate 管引用计数。
        let dwrite = unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)? };
        Ok(Self {
            dwrite,
            family: HSTRING::from(UI_FONT_FAMILY),
            locale: HSTRING::from(locale),
            formats: RefCell::new(HashMap::new()),
        })
    }

    /// 单行、水平垂直居中的文字格式（按字号字重缓存）。
    pub(super) fn format(&self, size: f32, weight: u16) -> Result<IDWriteTextFormat> {
        let key = (size.to_bits(), weight);
        if let Some(format) = self.formats.borrow().get(&key) {
            return Ok(format.clone());
        }
        // SAFETY: 参数都是本结构持有的字符串和常量；返回的格式对象由 windows crate 管理。
        let format = unsafe {
            let format = self.dwrite.CreateTextFormat(
                &self.family,
                None::<&IDWriteFontCollection>,
                DWRITE_FONT_WEIGHT(i32::from(weight)),
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                &self.locale,
            )?;
            format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
            format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
            format
        };
        self.formats.borrow_mut().insert(key, format.clone());
        Ok(format)
    }

    fn measure(&self, text: &str, size: f32, weight: u16) -> Result<f32> {
        let format = self.format(size, weight)?;
        let wide: Vec<u16> = text.encode_utf16().collect();
        let mut metrics = DWRITE_TEXT_METRICS::default();
        // SAFETY: `wide` 和 `metrics` 在调用期间有效；排版框不限宽高，量出的就是单行自然宽度。
        unsafe {
            let layout = self
                .dwrite
                .CreateTextLayout(&wide, &format, f32::MAX, f32::MAX)?;
            // 居中对齐在无限宽的框里会把起点推到极远处，量宽时改回左对齐。
            layout.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_LEADING)?;
            layout.GetMetrics(&mut metrics)?;
        }
        Ok(metrics.widthIncludingTrailingWhitespace)
    }
}

impl TextMeasure for Text {
    fn text_width(&self, text: &str, size: f32, weight: u16) -> f32 {
        self.measure(text, size, weight).unwrap_or_else(|error| {
            tracing::debug!(%error, "screenshot overlay text not measured");
            0.0
        })
    }
}
