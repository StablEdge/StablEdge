//! 包裹附件复制：与 `chat_attachment_copy_local` 同一条落盘路径（含草稿 `threadId=""`）。

use std::path::PathBuf;

use super::copy_chip_files;
use crate::plugin::chat_chip::attach::VerifiedChipFile;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot-really-decodable";
const NAME: &str = "sample.png";

fn source(dir: &std::path::Path) -> VerifiedChipFile {
    let source: PathBuf = dir.join(NAME);
    std::fs::write(&source, PNG).unwrap();
    VerifiedChipFile {
        relative: format!("payload/{NAME}"),
        source,
        name: NAME.to_owned(),
        size: PNG.len() as u64,
    }
}

#[test]
fn copies_into_thread_in_dir_with_immutable_tf_name() {
    let package = tempfile::tempdir().unwrap();
    let conversations = tempfile::tempdir().unwrap();
    let attachments =
        copy_chip_files(conversations.path(), "thread-1", &[source(package.path())]).unwrap();
    assert_eq!(attachments.len(), 1);
    let attachment = &attachments[0];
    assert!(attachment.id.starts_with("tf-"));
    assert_eq!(attachment.name, NAME);
    assert_eq!(attachment.size, PNG.len() as u64);
    let stored = std::fs::canonicalize(&attachment.stored_path).unwrap();
    assert_eq!(std::fs::read(&stored).unwrap(), PNG);
    let in_dir = std::fs::canonicalize(conversations.path().join("thread-1").join("in")).unwrap();
    assert!(stored.starts_with(&in_dir), "{stored:?}");
    // 解不出缩略图时给 null，不给空串。
    assert_ne!(attachment.thumbnail_data_url.as_deref(), Some(""));
}

#[test]
fn draft_thread_uses_the_same_draft_dir_as_copy_local() {
    let package = tempfile::tempdir().unwrap();
    let conversations = tempfile::tempdir().unwrap();
    let attachments = copy_chip_files(conversations.path(), "", &[source(package.path())]).unwrap();
    let stored = std::fs::canonicalize(&attachments[0].stored_path).unwrap();
    let draft_in = std::fs::canonicalize(conversations.path().join("in")).unwrap();
    assert!(stored.starts_with(&draft_in), "{stored:?}");
    assert!(draft_in.join("manifest.json").is_file());
}

#[test]
fn bad_thread_id_is_rejected_before_copying() {
    let package = tempfile::tempdir().unwrap();
    let conversations = tempfile::tempdir().unwrap();
    for thread_id in ["../escape", " ", "CON"] {
        assert!(
            copy_chip_files(conversations.path(), thread_id, &[source(package.path())]).is_err(),
            "{thread_id}"
        );
    }
    assert_eq!(std::fs::read_dir(conversations.path()).unwrap().count(), 0);
}
