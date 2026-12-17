use super::*;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut out = PNG_SIGNATURE.to_vec();
    out.extend_from_slice(&13u32.to_be_bytes());
    out.extend_from_slice(IHDR_TYPE);
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    out
}

fn package(entries: &[(&str, &[u8])]) -> Cursor<Vec<u8>> {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(*name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    Cursor::new(writer.finish().unwrap().into_inner())
}

const MANIFEST: &str = r#"{"format":"stabledge-theme","schemaVersion":1,"id":"sea","name":{"zh-CN":"海\u0007风","en":"Sea"},"author":"Ann","version":"1.0"}"#;

#[test]
fn summary_and_icon_are_read_without_decoding() {
    let icon = png(256, 256);
    let preview = png(1280, 800);
    let peeked = peek(
        package(&[
            (MANIFEST_FILE, MANIFEST.as_bytes()),
            (ICON_FILE, &icon),
            (PREVIEW_FILE, &preview),
        ]),
        ImageChoice::IconFirst,
    )
    .unwrap();
    assert_eq!(peeked.summary.localized_name("zh-CN"), Some("海风"));
    assert_eq!(peeked.summary.localized_name("en-US"), Some("Sea"));
    assert_eq!(peeked.summary.author.as_deref(), Some("Ann"));
    let image = peeked.image.unwrap();
    assert_eq!((image.file, image.width), (ICON_FILE, 256));

    let preview_first = read_image(
        package(&[
            (MANIFEST_FILE, MANIFEST.as_bytes()),
            (ICON_FILE, &icon),
            (PREVIEW_FILE, &preview),
        ]),
        ImageChoice::PreviewFirst,
    )
    .unwrap()
    .unwrap();
    assert_eq!(preview_first.file, PREVIEW_FILE);
}

#[test]
fn bad_packages_return_errors_instead_of_panicking() {
    assert_eq!(
        read_summary(Cursor::new(b"not a zip".to_vec())),
        Err(PeekError::NotZip)
    );
    assert_eq!(
        read_summary(package(&[(ICON_FILE, b"x")])),
        Err(PeekError::ManifestMissing)
    );
    assert_eq!(
        read_summary(package(&[(MANIFEST_FILE, br#"{"format":"other"}"#)])),
        Err(PeekError::NotTheme)
    );
    let big = vec![b' '; (MAX_MANIFEST_BYTES + 1) as usize];
    assert_eq!(
        read_summary(package(&[(MANIFEST_FILE, &big)])),
        Err(PeekError::ManifestTooLarge)
    );
}

#[test]
fn images_with_bad_headers_or_sizes_are_skipped() {
    assert_eq!(png_dimensions(&png(0, 10)), None);
    assert_eq!(png_dimensions(&png(MAX_IMAGE_DIMENSION + 1, 10)), None);
    assert_eq!(png_dimensions(b"\x89PNG"), None);
    let huge = vec![0u8; (MAX_IMAGE_BYTES + 1) as usize];
    let image = read_image(
        package(&[
            (MANIFEST_FILE, MANIFEST.as_bytes()),
            (ICON_FILE, &huge),
            (PREVIEW_FILE, b"junk"),
        ]),
        ImageChoice::IconFirst,
    )
    .unwrap();
    assert_eq!(image, None);
}
