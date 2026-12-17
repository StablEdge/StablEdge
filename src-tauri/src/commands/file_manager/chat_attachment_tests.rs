//! Q161⑧：附件入口（copy_local / save_paste）的 thread_id 越界拒绝。

use super::{copy_local_into, store_in_bytes};
use crate::commands::error::CommandResult;
use crate::commands::file_manager::attachment_guard::MAX_ATTACHMENT_THREAD_ID_LEN;
use crate::commands::file_manager::AttachmentRecord;
use std::ffi::OsString;
use std::path::Path;

const OP: &str = "chat_attachment_store_test";

/// copy_local（拖拽 / 选择文件）与 save_paste（store_in_bytes）两条入口。
fn both_entries(conv: &Path, src: &Path, id: &str) -> [CommandResult<AttachmentRecord>; 2] {
    let src = src.to_string_lossy().to_string();
    [
        copy_local_into(conv, src, "a.png".into(), id.into()),
        store_in_bytes(conv, id, b"png", "a.png", OP),
    ]
}

fn entries(dir: &Path) -> Vec<OsString> {
    let mut names: Vec<_> = std::fs::read_dir(dir)
        .expect("list dir")
        .map(|entry| entry.expect("entry").file_name())
        .collect();
    names.sort();
    names
}

#[test]
fn chat_attachment_draft_thread_lands_in_conversations_in() {
    let root = tempfile::tempdir().expect("tempdir");
    let conv = root.path().join("conversations");
    let src = root.path().join("src.png");
    std::fs::write(&src, b"png").expect("src");
    for record in both_entries(&conv, &src, "") {
        let Ok(record) = record else {
            panic!("draft thread_id must be accepted")
        };
        let stored = std::fs::canonicalize(record.stored_path).expect("stored");
        let draft_in = std::fs::canonicalize(conv.join("in")).expect("draft in dir");
        assert_eq!(stored.parent(), Some(draft_in.as_path()));
    }
}

#[test]
fn chat_attachment_valid_thread_lands_in_thread_in() {
    let root = tempfile::tempdir().expect("tempdir");
    let conv = root.path().join("conversations");
    let src = root.path().join("src.png");
    std::fs::write(&src, b"png").expect("src");
    for record in both_entries(&conv, &src, "thread-1730000000000") {
        let Ok(record) = record else {
            panic!("valid thread_id must be accepted")
        };
        let stored = std::fs::canonicalize(record.stored_path).expect("stored");
        let thread_in =
            std::fs::canonicalize(conv.join("thread-1730000000000").join("in")).expect("in dir");
        assert_eq!(stored.parent(), Some(thread_in.as_path()));
    }
}

#[test]
fn chat_attachment_save_paste_does_not_echo_the_image_back() {
    let root = tempfile::tempdir().expect("tempdir");
    let conv = root.path().join("conversations");
    let src = root.path().join("src.png");
    let mut png = Vec::new();
    image::DynamicImage::ImageRgb8(image::RgbImage::new(8, 8))
        .write_to(
            &mut std::io::Cursor::new(&mut png),
            image::ImageOutputFormat::Png,
        )
        .expect("encode png");
    std::fs::write(&src, &png).expect("src");
    let [copied, pasted] = both_entries(&conv, &src, "thread-1");
    let copied = copied.unwrap_or_else(|_| panic!("copy_local"));
    assert!(copied.thumbnail_data_url.starts_with("data:image/"));
    let pasted = pasted.unwrap_or_else(|_| panic!("save_paste"));
    assert_eq!(pasted.thumbnail_data_url, "");
}

#[test]
fn chat_attachment_thread_id_traversal_writes_nothing_outside() {
    let root = tempfile::tempdir().expect("tempdir");
    let conv = root.path().join("user").join("conversations");
    std::fs::create_dir_all(&conv).expect("conv dir");
    let src = root.path().join("src.png");
    std::fs::write(&src, b"png").expect("src");
    let absolute = root.path().join("abs").to_string_lossy().to_string();
    let too_long = "a".repeat(MAX_ATTACHMENT_THREAD_ID_LEN + 1);
    for id in [
        " ",
        ".",
        "..",
        "../x",
        "..\\..\\x",
        absolute.as_str(),
        too_long.as_str(),
    ] {
        for result in both_entries(&conv, &src, id) {
            let code = match result {
                Ok(_) => panic!("thread_id {id:?} must be rejected"),
                Err(error) => error.code,
            };
            assert_eq!(code, "VALIDATION_FAILED", "{id}");
        }
    }
    assert_eq!(
        entries(root.path()),
        ["src.png", "user"].map(OsString::from)
    );
    assert_eq!(
        entries(&root.path().join("user")),
        [OsString::from("conversations")]
    );
    assert!(entries(&conv).is_empty());
}
