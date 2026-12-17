//! 共享解包核心的单测：zip 全部用代码现场构造，内容是无意义的占位字节。

use super::test_support::{build_zip, forge_declared_size, zeros_entry, MIB};
use super::*;
use std::io::Cursor;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

const KIB: usize = 1024;

/// 缩小的上限：3 个条目 / 单文件 8 字节 / 总量 10 字节；压缩比用默认值。
const TINY: ExtractLimits = ExtractLimits {
    max_entries: 3,
    max_archive_bytes: u64::MAX,
    max_expanded_bytes: 10,
    max_single_file_bytes: 8,
    max_compression_ratio: Some(DEFAULT_MAX_COMPRESSION_RATIO),
};

/// 足够宽松、只让压缩比生效的上限。
const RATIO_ONLY: ExtractLimits = ExtractLimits {
    max_entries: 16,
    max_archive_bytes: u64::MAX,
    max_expanded_bytes: u64::MAX,
    max_single_file_bytes: u64::MAX,
    max_compression_ratio: Some(DEFAULT_MAX_COMPRESSION_RATIO),
};

fn stored(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
    build_zip(entries, CompressionMethod::Stored)
}

fn filler(len: usize) -> Vec<u8> {
    vec![b'x'; len]
}

fn extract(
    bytes: &[u8],
    destination: &Path,
    limits: &ExtractLimits,
) -> Result<(), ArchiveExtractError> {
    extract_all(Cursor::new(bytes), bytes.len() as u64, destination, limits)
}

#[test]
fn normal_package_extracts_with_nested_directories() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = stored(&[
        ("docs/", Vec::new()),
        ("docs/a.txt", filler(4)),
        ("b.txt", filler(6)),
    ]);
    extract(&bytes, &out, &TINY).expect("exact limits fit");
    assert_eq!(
        fs::read(out.join("docs").join("a.txt")).expect("a"),
        filler(4)
    );
    assert_eq!(fs::read(out.join("b.txt")).expect("b"), filler(6));
}

#[test]
fn deflated_text_under_ratio_limit_extracts() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    // 2 MiB 伪随机小写字母（压缩比约 1.6）+ 一个 512 KiB 的全零文件（小于豁免阈值，
    // 压缩比再高也放行）。
    let mut state: u32 = 0x2545_f491;
    let text: Vec<u8> = (0..2 * MIB)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            b'a' + (state % 26) as u8
        })
        .collect();
    let bytes = build_zip(
        &[
            ("text.bin", text.clone()),
            ("zeros.bin", vec![0; 512 * KIB]),
        ],
        CompressionMethod::Deflated,
    );
    extract(&bytes, &out, &RATIO_ONLY).expect("ordinary content fits");
    assert_eq!(fs::read(out.join("text.bin")).expect("text"), text);
}

#[test]
fn expanded_total_over_limit_is_rejected_and_destination_removed() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = stored(&[
        ("a.txt", filler(4)),
        ("b.txt", filler(4)),
        ("c.txt", filler(3)),
    ]);
    assert!(matches!(
        extract(&bytes, &out, &TINY),
        Err(ArchiveExtractError::ExpandedTooLarge)
    ));
    assert!(!out.exists(), "已写出的前两个文件必须随目录一起清掉");
}

#[test]
fn entry_count_over_limit_is_rejected_and_destination_removed() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = stored(&[
        ("d/", Vec::new()),
        ("a.txt", filler(1)),
        ("b.txt", filler(1)),
        ("c.txt", filler(1)),
    ]);
    assert!(matches!(
        extract(&bytes, &out, &TINY),
        Err(ArchiveExtractError::TooManyEntries)
    ));
    assert!(!out.exists());
}

#[test]
fn understated_declared_size_does_not_bypass_single_file_limit() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let mut bytes = build_zip(&[("big.txt", filler(64))], CompressionMethod::Deflated);
    forge_declared_size(&mut bytes, 1);
    assert!(matches!(
        extract(&bytes, &out, &TINY),
        Err(ArchiveExtractError::FileTooLarge)
    ));
    assert!(!out.exists());
}

#[test]
fn understated_declared_size_does_not_bypass_total_limit() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let mut bytes = stored(&[("a.txt", filler(8)), ("b.txt", filler(8))]);
    forge_declared_size(&mut bytes, 0);
    assert!(matches!(
        extract(&bytes, &out, &TINY),
        Err(ArchiveExtractError::ExpandedTooLarge)
    ));
    assert!(!out.exists());
}

#[test]
fn compression_ratio_over_limit_is_rejected_and_destination_removed() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = build_zip(
        &[("ok.txt", filler(4)), ("zeros.bin", zeros_entry())],
        CompressionMethod::Deflated,
    );
    assert!(matches!(
        extract(&bytes, &out, &RATIO_ONLY),
        Err(ArchiveExtractError::CompressionRatioTooHigh)
    ));
    assert!(!out.exists());
}

#[test]
fn disabled_ratio_limit_accepts_highly_compressible_entry() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bytes = build_zip(&[("zeros.bin", zeros_entry())], CompressionMethod::Deflated);
    let limits = ExtractLimits {
        max_compression_ratio: None,
        ..RATIO_ONLY
    };
    extract(&bytes, &temp.path().join("out"), &limits).expect("ratio unchecked");
}

#[test]
fn archive_bytes_over_limit_is_rejected() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bytes = stored(&[("a.txt", filler(1))]);
    let limits = ExtractLimits {
        max_archive_bytes: bytes.len() as u64 - 1,
        ..TINY
    };
    assert!(matches!(
        extract(&bytes, &temp.path().join("out"), &limits),
        Err(ArchiveExtractError::ArchiveTooLarge)
    ));
}

#[test]
fn parent_traversal_and_absolute_paths_are_rejected() {
    for name in ["../escape.txt", "a/../../escape.txt", "/abs.txt"] {
        let temp = tempfile::tempdir().expect("tempdir");
        let out = temp.path().join("out");
        let bytes = stored(&[(name, filler(1))]);
        assert!(
            matches!(
                extract(&bytes, &out, &TINY),
                Err(ArchiveExtractError::UnsafePath)
            ),
            "{name} 必须被拒"
        );
        assert!(!out.exists());
        assert!(!temp.path().join("escape.txt").exists());
    }
}

#[test]
fn symlink_entries_are_rejected() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .add_symlink("link", "target.txt", SimpleFileOptions::default())
        .expect("symlink entry");
    let bytes = writer.finish().expect("finish").into_inner();
    assert!(matches!(
        extract(&bytes, &out, &TINY),
        Err(ArchiveExtractError::SymlinkRejected)
    ));
    assert!(!out.exists());
}

#[test]
fn selected_extraction_counts_only_selected_entries() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("out");
    let bytes = stored(&[
        ("root/keep/a.txt", filler(4)),
        ("root/skip/b.txt", filler(8)),
        ("root/skip/c.txt", filler(8)),
        ("root/keep/d.txt", filler(4)),
    ]);
    let prefix = Path::new("root").join("keep");
    extract_selected(
        Cursor::new(&bytes),
        bytes.len() as u64,
        &out,
        &TINY,
        |path| path.strip_prefix(&prefix).ok().map(Path::to_path_buf),
    )
    .expect("only 8 selected bytes are written");
    assert!(out.join("a.txt").exists());
    assert!(out.join("d.txt").exists());
    assert!(!out.join("b.txt").exists());
}

#[test]
fn read_entry_limited_ignores_understated_declared_size() {
    let mut bytes = build_zip(
        &[("manifest.json", filler(64))],
        CompressionMethod::Deflated,
    );
    forge_declared_size(&mut bytes, 1);
    let len = bytes.len() as u64;
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).expect("zip");
    let mut entry = archive.by_index(0).expect("entry");
    assert!(matches!(
        read_entry_limited(&mut entry, len, 16, None),
        Err(ArchiveExtractError::FileTooLarge)
    ));
}

#[test]
fn read_entry_limited_returns_content_within_limit() {
    let bytes = stored(&[("manifest.json", filler(16))]);
    let len = bytes.len() as u64;
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).expect("zip");
    let mut entry = archive.by_index(0).expect("entry");
    let content = read_entry_limited(&mut entry, len, 16, Some(DEFAULT_MAX_COMPRESSION_RATIO))
        .expect("exact limit fits");
    assert_eq!(content, filler(16));
}
