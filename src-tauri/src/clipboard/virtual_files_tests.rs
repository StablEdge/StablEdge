use super::*;
use std::io::Cursor;

/// 测试用描述项：名字、可选大小、是否目录。
struct Item<'a> {
    name: &'a str,
    size: Option<u64>,
    directory: bool,
}

fn file(name: &str, size: Option<u64>) -> Item<'_> {
    Item {
        name,
        size,
        directory: false,
    }
}

/// 按 `FILEGROUPDESCRIPTORW` 布局拼字节。
fn descriptor(items: &[Item<'_>]) -> Vec<u8> {
    let mut raw = (items.len() as u32).to_le_bytes().to_vec();
    for item in items {
        let mut entry = vec![0u8; FILE_DESCRIPTOR_BYTES];
        let mut flags = FD_ATTRIBUTES_FLAG;
        if let Some(size) = item.size {
            flags |= FD_FILESIZE_FLAG;
            entry[FD_SIZE_HIGH_OFFSET..FD_SIZE_HIGH_OFFSET + 4]
                .copy_from_slice(&((size >> 32) as u32).to_le_bytes());
            entry[FD_SIZE_LOW_OFFSET..FD_SIZE_LOW_OFFSET + 4]
                .copy_from_slice(&(size as u32).to_le_bytes());
        }
        if item.directory {
            entry[FD_ATTRIBUTES_OFFSET..FD_ATTRIBUTES_OFFSET + 4]
                .copy_from_slice(&FILE_ATTRIBUTE_DIRECTORY_BIT.to_le_bytes());
        }
        entry[FD_FLAGS_OFFSET..FD_FLAGS_OFFSET + 4].copy_from_slice(&flags.to_le_bytes());
        for (i, unit) in item.name.encode_utf16().take(FD_NAME_UNITS).enumerate() {
            let at = FD_NAME_OFFSET + i * 2;
            entry[at..at + 2].copy_from_slice(&unit.to_le_bytes());
        }
        raw.extend_from_slice(&entry);
    }
    raw
}

fn small_limits() -> VirtualPasteLimits {
    VirtualPasteLimits {
        max_files: 2,
        max_file_bytes: 10,
        max_total_bytes: 15,
    }
}

#[test]
fn descriptor_entries_carry_name_size_and_index() {
    let raw = descriptor(&[
        file("报告.docx", Some(1234)),
        file("big.bin", Some((5u64 << 32) + 7)),
        file("no-size.txt", None),
    ]);
    let entries = parse_file_group_descriptor(&raw).expect("parse");
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].raw_name, "报告.docx");
    assert_eq!(entries[0].declared_size, Some(1234));
    assert_eq!(entries[1].declared_size, Some((5u64 << 32) + 7));
    assert_eq!(entries[2].declared_size, None);
    assert_eq!(
        entries.iter().map(|e| e.index).collect::<Vec<_>>(),
        [0, 1, 2]
    );
    assert!(entries.iter().all(|e| !e.is_directory));
}

#[test]
fn descriptor_name_without_terminator_uses_all_units() {
    let long = "x".repeat(FD_NAME_UNITS + 40);
    let entries = parse_file_group_descriptor(&descriptor(&[file(&long, None)])).expect("parse");
    assert_eq!(entries[0].raw_name.chars().count(), FD_NAME_UNITS);
}

#[test]
fn descriptor_marks_directories() {
    let raw = descriptor(&[Item {
        name: "folder",
        size: None,
        directory: true,
    }]);
    assert!(parse_file_group_descriptor(&raw).expect("parse")[0].is_directory);
}

#[test]
fn descriptor_with_zero_items_is_empty() {
    assert_eq!(
        parse_file_group_descriptor(&descriptor(&[])),
        Ok(Vec::new())
    );
}

#[test]
fn truncated_or_lying_descriptor_is_rejected() {
    assert_eq!(
        parse_file_group_descriptor(&[1, 0]),
        Err(DescriptorTruncated)
    );
    let mut raw = descriptor(&[file("a.txt", None)]);
    raw.truncate(raw.len() - 1);
    assert_eq!(parse_file_group_descriptor(&raw), Err(DescriptorTruncated));
    // cItems 声明了天文数字：不能越界读，也不能乘法溢出。
    assert_eq!(
        parse_file_group_descriptor(&u32::MAX.to_le_bytes()),
        Err(DescriptorTruncated)
    );
}

#[test]
fn file_names_cannot_escape_or_carry_illegal_characters() {
    assert_eq!(sanitize_file_name("..\\..\\Windows\\evil.exe"), "evil.exe");
    assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
    assert_eq!(sanitize_file_name("子目录\\合同 v2.pdf"), "合同 v2.pdf");
    assert_eq!(sanitize_file_name("re:port?<1>.txt"), "re_port__1_.txt");
    assert_eq!(sanitize_file_name("a\u{0}b\u{7}.md"), "ab.md");
    assert_eq!(sanitize_file_name("CON.txt"), "_CON.txt");
    assert_eq!(sanitize_file_name("notes.txt. . "), "notes.txt");
    assert_eq!(sanitize_file_name(".."), "file");
    assert_eq!(sanitize_file_name(""), "file");
}

#[test]
fn plan_sanitizes_names_and_skips_directories() {
    let entries = parse_file_group_descriptor(&descriptor(&[
        Item {
            name: "dir",
            size: None,
            directory: true,
        },
        file("dir\\..\\a:b.txt", Some(3)),
    ]))
    .expect("parse");
    let plan = plan_virtual_files(&entries, &small_limits());
    assert_eq!(
        plan.accepted,
        vec![PlannedFile {
            index: 1,
            name: "a_b.txt".to_owned(),
            declared_size: Some(3),
        }]
    );
    assert!(plan.skipped.is_empty());
}

#[test]
fn plan_enforces_size_and_count_limits() {
    let entries = parse_file_group_descriptor(&descriptor(&[
        file("too-big.bin", Some(11)),
        file("a.txt", Some(10)),
        file("b.txt", None),
        file("c.txt", Some(1)),
    ]))
    .expect("parse");
    let plan = plan_virtual_files(&entries, &small_limits());
    assert_eq!(
        plan.accepted.iter().map(|f| f.index).collect::<Vec<_>>(),
        [1, 2]
    );
    assert_eq!(
        plan.skipped,
        [
            VirtualPasteSkipReason::TooLarge,
            VirtualPasteSkipReason::TooMany
        ]
    );
}

#[test]
fn default_limits_are_the_named_constants() {
    let limits = VirtualPasteLimits::DEFAULT;
    assert_eq!(limits.max_files, VIRTUAL_PASTE_MAX_FILES);
    assert_eq!(limits.max_file_bytes, VIRTUAL_PASTE_MAX_FILE_BYTES);
    assert_eq!(limits.max_total_bytes, VIRTUAL_PASTE_MAX_TOTAL_BYTES);
    assert!(limits.max_file_bytes <= limits.max_total_bytes);
}

#[test]
fn read_cap_shrinks_with_the_total_budget() {
    let limits = small_limits();
    assert_eq!(limits.next_read_cap(0), Some(10));
    assert_eq!(limits.next_read_cap(9), Some(6));
    assert_eq!(limits.next_read_cap(15), None);
    assert_eq!(limits.next_read_cap(u64::MAX), None);
}

#[test]
fn read_capped_accepts_up_to_cap_and_rejects_beyond() {
    assert_eq!(
        read_capped(Cursor::new(vec![7u8; 10]), 10).expect("read"),
        Some(vec![7u8; 10])
    );
    assert_eq!(
        read_capped(Cursor::new(vec![7u8; 11]), 10).expect("read"),
        None
    );
    assert_eq!(
        read_capped(Cursor::new(Vec::new()), 0).expect("read"),
        Some(Vec::new())
    );
    assert_eq!(read_capped(Cursor::new(vec![1u8]), 0).expect("read"), None);
}

#[test]
fn hglobal_padding_is_trimmed_to_declared_size_only() {
    let mut padded = vec![1u8, 2, 3, 0, 0];
    trim_to_declared(&mut padded, Some(3));
    assert_eq!(padded, [1, 2, 3]);
    let mut short = vec![1u8, 2];
    trim_to_declared(&mut short, Some(5));
    assert_eq!(short, [1, 2]);
    let mut unknown = vec![1u8, 0];
    trim_to_declared(&mut unknown, None);
    assert_eq!(unknown, [1, 0]);
}

#[test]
fn read_capped_surfaces_reader_errors() {
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("stream broken"))
        }
    }
    assert!(read_capped(Broken, 10).is_err());
}
