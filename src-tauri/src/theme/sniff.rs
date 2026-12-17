//! 按文件头识别格式（方案 3.5 第 1 条：不靠扩展名判断格式）。扩展名只决定「应该是什么」，
//! 文件头对不上整包拒。视频只看容器头，宿主不解码。

use super::codes;
use super::entry_names::{
    EXT_JPEG, EXT_JPG, EXT_MP4, EXT_OTF, EXT_PNG, EXT_SVG, EXT_TTF, EXT_WEBM, EXT_WOFF2,
};
use super::error::{ThemeError, ThemeResult};

/// 识别要读的文件头字节数（webm 的 DocType 一般在前 40 字节内）。
pub const SNIFF_BYTES: usize = 64;

const PNG_MAGIC: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const JPEG_MAGIC: &[u8] = &[0xFF, 0xD8, 0xFF];
const SFNT_TRUETYPE: &[u8] = &[0x00, 0x01, 0x00, 0x00];
const SFNT_TRUE: &[u8] = b"true";
const SFNT_OPENTYPE: &[u8] = b"OTTO";
const WOFF2_MAGIC: &[u8] = b"wOF2";
const MP4_FTYP: &[u8] = b"ftyp";
const MP4_FTYP_OFFSET: usize = 4;
const EBML_MAGIC: &[u8] = &[0x1A, 0x45, 0xDF, 0xA3];
const WEBM_DOCTYPE: &[u8] = b"webm";
const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];
const SVG_OPEN: &[u8] = b"<svg";
const XML_DECL: &[u8] = b"<?xml";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sniffed {
    Png,
    Jpeg,
    Svg,
    Sfnt,
    Woff2,
    Mp4,
    Webm,
}

impl Sniffed {
    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Svg => "image/svg+xml",
            Self::Sfnt => "font/ttf",
            Self::Woff2 => "font/woff2",
            Self::Mp4 => "video/mp4",
            Self::Webm => "video/webm",
        }
    }
}

fn detect(head: &[u8]) -> Option<Sniffed> {
    if head.starts_with(PNG_MAGIC) {
        return Some(Sniffed::Png);
    }
    if head.starts_with(JPEG_MAGIC) {
        return Some(Sniffed::Jpeg);
    }
    if head.starts_with(SFNT_TRUETYPE)
        || head.starts_with(SFNT_TRUE)
        || head.starts_with(SFNT_OPENTYPE)
    {
        return Some(Sniffed::Sfnt);
    }
    if head.starts_with(WOFF2_MAGIC) {
        return Some(Sniffed::Woff2);
    }
    if head.get(MP4_FTYP_OFFSET..MP4_FTYP_OFFSET + MP4_FTYP.len()) == Some(MP4_FTYP) {
        return Some(Sniffed::Mp4);
    }
    if head.starts_with(EBML_MAGIC) && head.windows(WEBM_DOCTYPE.len()).any(|w| w == WEBM_DOCTYPE) {
        return Some(Sniffed::Webm);
    }
    let text = head.strip_prefix(UTF8_BOM).unwrap_or(head);
    let start = text
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(text.len());
    let text = &text[start..];
    if text.starts_with(SVG_OPEN) || text.starts_with(XML_DECL) {
        return Some(Sniffed::Svg);
    }
    None
}

fn expected_for(ext: &str) -> &'static [Sniffed] {
    match ext {
        EXT_PNG => &[Sniffed::Png],
        EXT_JPG | EXT_JPEG => &[Sniffed::Jpeg],
        EXT_SVG => &[Sniffed::Svg],
        EXT_TTF | EXT_OTF => &[Sniffed::Sfnt],
        EXT_WOFF2 => &[Sniffed::Woff2],
        EXT_MP4 => &[Sniffed::Mp4],
        EXT_WEBM => &[Sniffed::Webm],
        _ => &[],
    }
}

/// 文件头必须和扩展名对得上。
pub fn sniff_for_ext(head: &[u8], ext: &str, name: &str) -> ThemeResult<Sniffed> {
    detect(head)
        .filter(|found| expected_for(ext).contains(found))
        .ok_or_else(|| {
            ThemeError::new(
                codes::HEADER_MISMATCH,
                format!("文件内容和扩展名对不上：{name}"),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_must_match_extension() {
        assert_eq!(
            sniff_for_ext(PNG_MAGIC, EXT_PNG, "a").unwrap(),
            Sniffed::Png
        );
        assert_eq!(
            sniff_for_ext(PNG_MAGIC, EXT_JPG, "a").unwrap_err().code,
            codes::HEADER_MISMATCH
        );
        assert_eq!(
            sniff_for_ext(b"OTTO....", EXT_TTF, "a").unwrap(),
            Sniffed::Sfnt
        );
        assert_eq!(
            sniff_for_ext(b"\0\0\0\x18ftypisom", EXT_MP4, "a").unwrap(),
            Sniffed::Mp4
        );
        let mut webm = EBML_MAGIC.to_vec();
        webm.extend(b"\x42\x82\x84webm");
        assert_eq!(sniff_for_ext(&webm, EXT_WEBM, "a").unwrap(), Sniffed::Webm);
        assert_eq!(
            sniff_for_ext(b"  <svg xmlns=", EXT_SVG, "a").unwrap(),
            Sniffed::Svg
        );
        assert!(sniff_for_ext(b"<html>", EXT_SVG, "a").is_err());
        assert!(sniff_for_ext(b"wOFF", EXT_WOFF2, "a").is_err());
    }
}
