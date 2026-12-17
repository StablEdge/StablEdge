//! `qr_code` 域：把一段文本画成可以直接内联的二维码 SVG。
//!
//! 二维码一律在宿主画，前端不引入第三方二维码库。微信扫码接入和个人充值的付款码共用这一种
//! 画法：深色用 `currentColor`、浅色透明，放在前端的白纸纸面上显示。
//! 只做纯计算：不联网、不读写文件、不接触凭据。

pub mod codes;

use qrcode::render::svg;
use qrcode::QrCode;

use self::codes::{
    QR_CONTENT_INVALID, QR_CONTENT_MAX_BYTES, QR_DARK_COLOR, QR_LIGHT_COLOR, QR_MIN_DIMENSION_PX,
    QR_RENDER_FAILED, SVG_OPEN_TAG,
};
use crate::commands::error::{CommandResult, SerializableError};

/// 文本 → 二维码 SVG。
///
/// 渲染器会带上 XML 声明；那是给独立 `.svg` 文件用的，嵌进 HTML 文档里是一个非法节点，
/// 所以这里切掉，交出去的是可以直接内联的那一段。内容超出二维码容量时返回 `None`。
pub(crate) fn render_qr_svg(content: &str) -> Option<String> {
    let rendered = QrCode::new(content.as_bytes())
        .ok()?
        .render()
        .min_dimensions(QR_MIN_DIMENSION_PX, QR_MIN_DIMENSION_PX)
        .quiet_zone(true)
        .dark_color(svg::Color(QR_DARK_COLOR))
        .light_color(svg::Color(QR_LIGHT_COLOR))
        .build();
    let start = rendered.find(SVG_OPEN_TAG)?;
    Some(rendered[start..].to_owned())
}

fn validate_content(content: &str) -> Result<(), SerializableError> {
    if content.is_empty() || content.len() > QR_CONTENT_MAX_BYTES {
        return Err(SerializableError::new(
            QR_CONTENT_INVALID,
            "QR content is empty or too long",
        ));
    }
    Ok(())
}

fn render_checked(content: &str) -> CommandResult<String> {
    validate_content(content)?;
    render_qr_svg(content)
        .ok_or_else(|| SerializableError::new(QR_RENDER_FAILED, "Could not render the QR code"))
}

/// 把一段文本（如个人充值下单返回的付款链接）画成二维码 SVG。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn qr_code_render_svg(content: String) -> CommandResult<String> {
    render_checked(&content)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "mockpay://web-qr/wechat/R0123456789abcdef";

    #[test]
    fn renders_inline_svg_without_xml_declaration() {
        let svg = render_checked(SAMPLE).expect("sample renders");
        assert!(svg.starts_with(SVG_OPEN_TAG));
        assert!(svg.contains(QR_DARK_COLOR));
    }

    #[test]
    fn rejects_empty_content() {
        let err = render_checked("").expect_err("empty is rejected");
        assert_eq!(err.code, QR_CONTENT_INVALID);
    }

    #[test]
    fn rejects_content_over_limit() {
        let long = "a".repeat(QR_CONTENT_MAX_BYTES + 1);
        let err = render_checked(&long).expect_err("over limit is rejected");
        assert_eq!(err.code, QR_CONTENT_INVALID);
    }

    #[test]
    fn accepts_content_at_limit() {
        let at_limit = "a".repeat(QR_CONTENT_MAX_BYTES);
        assert!(render_checked(&at_limit).is_ok());
    }
}
