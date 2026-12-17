//! 包裹图标的文件头嗅探。只认 PNG / JPEG / WebP / GIF / SVG；SVG 只查是 UTF-8 XML、根元素是
//! `svg`。前端一律当图片渲染（`<img src="data:image/svg+xml;base64,…">`），不内联、不执行脚本，
//! 所以这里不解析 SVG 内容。

pub const MEDIA_TYPE_PNG: &str = "image/png";
pub const MEDIA_TYPE_JPEG: &str = "image/jpeg";
pub const MEDIA_TYPE_WEBP: &str = "image/webp";
pub const MEDIA_TYPE_GIF: &str = "image/gif";
pub const MEDIA_TYPE_SVG: &str = "image/svg+xml";

const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
const JPEG_MAGIC: &[u8] = &[0xFF, 0xD8, 0xFF];
const GIF87_MAGIC: &[u8] = b"GIF87a";
const GIF89_MAGIC: &[u8] = b"GIF89a";
const RIFF_MAGIC: &[u8] = b"RIFF";
const WEBP_MAGIC: &[u8] = b"WEBP";
const WEBP_TAG_RANGE: std::ops::Range<usize> = 8..12;
const UTF8_BOM: &str = "\u{feff}";
const XML_PI_OPEN: &str = "<?";
const XML_PI_CLOSE: &str = "?>";
const COMMENT_OPEN: &str = "<!--";
const COMMENT_CLOSE: &str = "-->";
const DOCTYPE_OPEN: &str = "<!DOCTYPE";
const SVG_ROOT: &str = "<svg";
const NOT_AN_IMAGE: &str = "not an image (PNG / JPEG / WebP / GIF / SVG)";

/// 嗅探出图片类型（`data:` URL 用的 media type）；不是这五种之一就给原因。
pub fn sniff_chip_icon(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.starts_with(PNG_MAGIC) {
        return Ok(MEDIA_TYPE_PNG);
    }
    if bytes.starts_with(JPEG_MAGIC) {
        return Ok(MEDIA_TYPE_JPEG);
    }
    if bytes.starts_with(GIF87_MAGIC) || bytes.starts_with(GIF89_MAGIC) {
        return Ok(MEDIA_TYPE_GIF);
    }
    if bytes.starts_with(RIFF_MAGIC) && bytes.get(WEBP_TAG_RANGE) == Some(WEBP_MAGIC) {
        return Ok(MEDIA_TYPE_WEBP);
    }
    if is_svg(bytes) {
        return Ok(MEDIA_TYPE_SVG);
    }
    Err(NOT_AN_IMAGE.to_owned())
}

/// `<!DOCTYPE …>` 之后的位置；带内部子集 `[...]` 时跳过子集再找 `>`。
fn doctype_end(after: &str) -> Option<usize> {
    let close = after.find('>')?;
    match after.find('[') {
        Some(open) if open < close => {
            let bracket = open + after[open..].find(']')?;
            Some(bracket + after[bracket..].find('>')? + 1)
        }
        _ => Some(close + 1),
    }
}

/// 跳过 BOM、空白、XML 声明 / 处理指令、注释和 DOCTYPE 后，第一个元素是 `<svg`。
fn is_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let mut rest = text.strip_prefix(UTF8_BOM).unwrap_or(text);
    loop {
        rest = rest.trim_start();
        let skipped = if let Some(after) = rest.strip_prefix(XML_PI_OPEN) {
            after
                .find(XML_PI_CLOSE)
                .map(|end| &after[end + XML_PI_CLOSE.len()..])
        } else if let Some(after) = rest.strip_prefix(COMMENT_OPEN) {
            after
                .find(COMMENT_CLOSE)
                .map(|end| &after[end + COMMENT_CLOSE.len()..])
        } else if let Some(after) = rest.strip_prefix(DOCTYPE_OPEN) {
            doctype_end(after).map(|end| &after[end..])
        } else {
            break;
        };
        match skipped {
            Some(next) => rest = next,
            None => return false,
        }
    }
    rest.strip_prefix(SVG_ROOT).is_some_and(|after| {
        after
            .chars()
            .next()
            .is_some_and(|next| next.is_whitespace() || matches!(next, '>' | '/'))
    })
}
