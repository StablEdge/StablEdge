use super::image::{
    sniff_chip_icon, MEDIA_TYPE_GIF, MEDIA_TYPE_JPEG, MEDIA_TYPE_PNG, MEDIA_TYPE_SVG,
    MEDIA_TYPE_WEBP,
};

#[test]
fn raster_formats_are_sniffed_by_magic_bytes() {
    let mut webp = b"RIFF".to_vec();
    webp.extend_from_slice(&[0, 0, 0, 0]);
    webp.extend_from_slice(b"WEBPVP8L");
    let cases: [(&[u8], &str); 5] = [
        (b"\x89PNG\r\n\x1a\nrest", MEDIA_TYPE_PNG),
        (&[0xFF, 0xD8, 0xFF, 0xE0], MEDIA_TYPE_JPEG),
        (b"GIF87a....", MEDIA_TYPE_GIF),
        (b"GIF89a....", MEDIA_TYPE_GIF),
        (&webp, MEDIA_TYPE_WEBP),
    ];
    for (bytes, expected) in cases {
        assert_eq!(sniff_chip_icon(bytes), Ok(expected));
    }
}

#[test]
fn svg_root_is_found_after_prolog() {
    let cases = [
        r#"<svg xmlns="http://www.w3.org/2000/svg"></svg>"#,
        "\u{feff}<svg>",
        "  \n<?xml version=\"1.0\"?>\n<!-- made by hand -->\n<svg viewBox=\"0 0 1 1\"/>",
        "<?xml version=\"1.0\"?><!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"x.dtd\"><svg/>",
        "<!DOCTYPE svg [<!ENTITY a \"b\">]>\n<svg\n>",
    ];
    for text in cases {
        assert_eq!(
            sniff_chip_icon(text.as_bytes()),
            Ok(MEDIA_TYPE_SVG),
            "{text}"
        );
    }
}

#[test]
fn non_images_are_rejected() {
    let cases: [&[u8]; 9] = [
        b"",
        b"hello",
        b"<html><svg></svg></html>",
        b"<svgx>",
        b"<!-- unterminated <svg>",
        b"<?xml version=\"1.0\"",
        b"RIFF\0\0\0\0WAVE",
        &[0xFF, 0xFE, 0x3C, 0x00],
        b"GIF90a",
    ];
    for bytes in cases {
        assert!(sniff_chip_icon(bytes).is_err(), "{bytes:?}");
    }
}
