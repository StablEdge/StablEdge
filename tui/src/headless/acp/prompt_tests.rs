use super::*;
use crate::headless::acp::rpc::errors;

/// 1×1 透明 PNG。
const PNG_BASE64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

fn text(value: &str) -> ContentBlock {
    ContentBlock::Text { text: value.into() }
}

fn image(data: &str, mime: &str) -> ContentBlock {
    ContentBlock::Image {
        data: data.into(),
        mime_type: mime.into(),
    }
}

#[test]
fn text_blocks_join_with_blank_lines() {
    let mut scratch = Scratch::default();
    let prompt = build(
        &[text("first  "), text("   "), text("second")],
        &mut scratch,
    )
    .unwrap();
    assert_eq!(prompt.text, "first\n\nsecond");
    assert!(prompt.attachments.is_empty());
    assert_eq!(prompt.dir, None);
}

#[test]
fn empty_or_unsupported_prompts_are_rejected() {
    let mut scratch = Scratch::default();
    assert_eq!(
        build(&[], &mut scratch).unwrap_err().code,
        errors::INVALID_PARAMS
    );
    assert_eq!(
        build(&[text(" ")], &mut scratch).unwrap_err().code,
        errors::INVALID_PARAMS
    );
    let unsupported = [text("hi"), ContentBlock::Unsupported];
    assert_eq!(
        build(&unsupported, &mut scratch).unwrap_err().code,
        errors::INVALID_PARAMS
    );
}

#[test]
fn resources_inline_text_and_name_binaries() {
    let mut scratch = Scratch::default();
    let blocks = [
        ContentBlock::ResourceLink {
            uri: "https://example.com/a".into(),
        },
        ContentBlock::Resource {
            resource: EmbeddedResource::Text {
                uri: "https://example.com/b.rs".into(),
                text: "fn b() {}".into(),
            },
        },
        ContentBlock::Resource {
            resource: EmbeddedResource::Blob {
                uri: "https://example.com/c.bin".into(),
            },
        },
    ];
    let prompt = build(&blocks, &mut scratch).unwrap();
    assert_eq!(
        prompt.text,
        "https://example.com/a\n\nhttps://example.com/b.rs\n```\nfn b() {}\n```\n\nhttps://example.com/c.bin"
    );
}

#[test]
fn long_resources_are_cut_with_a_note() {
    let long = "a".repeat(RESOURCE_TEXT_MAX + 10);
    let text = resource_text(&EmbeddedResource::Text {
        uri: "u".into(),
        text: long,
    });
    let body_len = "u\n```\n".len() + RESOURCE_TEXT_MAX + "\n```".len();
    assert!(text.len() > body_len, "note appended");
    assert!(text.starts_with("u\n```\naaa"));
}

#[test]
fn file_uris_become_local_paths() {
    #[cfg(unix)]
    {
        assert_eq!(local_or_uri("file:///home/a%20b/x.rs"), "/home/a b/x.rs");
        assert_eq!(local_or_uri("file://localhost/etc/hosts"), "/etc/hosts");
    }
    #[cfg(windows)]
    {
        assert_eq!(
            local_or_uri("file:///C:/Users/a%20b/x.rs"),
            r"C:\Users\a b\x.rs"
        );
    }
    assert_eq!(local_or_uri("file://server/share"), "file://server/share");
    assert_eq!(local_or_uri("file:///bad%zz"), "file:///bad%zz");
    assert_eq!(local_or_uri("zed://x"), "zed://x");
}

#[test]
fn images_are_written_to_a_private_turn_dir() {
    let mut scratch = Scratch::default();
    let prompt = build(
        &[text("look"), image(PNG_BASE64, "image/png")],
        &mut scratch,
    )
    .unwrap();
    assert_eq!(prompt.text, "look");
    let dir = prompt.dir.clone().unwrap();
    assert_eq!(prompt.attachments.len(), 1);
    let path = prompt.attachments[0]["path"].as_str().unwrap().to_owned();
    assert_eq!(prompt.attachments[0]["mime_type"], "image/png");
    assert!(path.ends_with("image-1.png"));
    assert_eq!(
        std::fs::read(&path).unwrap(),
        decode_base64(PNG_BASE64).unwrap()
    );
    let root = dir.parent().unwrap().to_path_buf();
    discard(Some(dir.as_path()));
    assert!(!dir.exists());
    drop(scratch);
    assert!(!root.exists());
}

#[test]
fn images_only_get_a_fallback_text() {
    let mut scratch = Scratch::default();
    let prompt = build(&[image(PNG_BASE64, "IMAGE/JPEG")], &mut scratch).unwrap();
    assert!(!prompt.text.trim().is_empty());
    assert!(prompt.attachments[0]["path"]
        .as_str()
        .unwrap()
        .ends_with(".jpg"));
}

#[test]
fn bad_images_fail_before_anything_is_written() {
    let mut scratch = Scratch::default();
    let too_many: Vec<ContentBlock> = (0..=IMAGE_COUNT_MAX)
        .map(|_| image(PNG_BASE64, "image/png"))
        .collect();
    assert_eq!(
        build(&too_many, &mut scratch).unwrap_err().code,
        errors::INVALID_PARAMS
    );
    assert_eq!(
        build(&[image(PNG_BASE64, "image/svg+xml")], &mut scratch)
            .unwrap_err()
            .code,
        errors::INVALID_PARAMS
    );
    assert_eq!(
        build(&[image("@@@", "image/png")], &mut scratch)
            .unwrap_err()
            .code,
        errors::INVALID_PARAMS
    );
    assert!(scratch.root.is_none());
}

#[test]
fn base64_decodes_standard_and_url_safe() {
    assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
    assert_eq!(decode_base64("aGVs\nbG8").unwrap(), b"hello");
    assert_eq!(decode_base64("-_8=").unwrap(), vec![0xFB, 0xFF]);
    assert_eq!(decode_base64("+/8=").unwrap(), vec![0xFB, 0xFF]);
    assert_eq!(decode_base64("").unwrap(), Vec::<u8>::new());
    assert_eq!(decode_base64("a*b"), None);
}

#[test]
fn cut_stays_on_char_boundaries() {
    assert_eq!(cut("abc", 10), "abc");
    assert_eq!(cut("abc", 2), "ab");
    // 「中」占 3 字节。
    assert_eq!(cut("中文", 4), "中");
}

#[test]
fn percent_decode_rejects_broken_escapes() {
    assert_eq!(percent_decode("a%2Fb").as_deref(), Some("a/b"));
    assert_eq!(percent_decode("a%2"), None);
    assert_eq!(percent_decode("%FF"), None);
}
