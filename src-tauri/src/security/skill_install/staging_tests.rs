use super::digest::digest_directory;
use super::*;
use std::io::{Cursor, Write};

/// 内存里的 zip 解包（生产只从文件句柄解包）。
pub(super) fn extract_archive_bytes(
    bytes: &[u8],
    destination: &Path,
    limits: StagingLimits,
) -> Result<DigestTable, SkillInstallError> {
    extract_archive_limited(Cursor::new(bytes), bytes.len() as u64, destination, limits)
}

#[tokio::test]
async fn external_agent_skill_directory_is_copied_without_mutating_source() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source = temp.path().join(".claude").join("skills").join("chatcut");
    fs::create_dir_all(source.join("resources")).expect("source directories");
    fs::write(
        source.join("SKILL.md"),
        "---\nname: chatcut\ndescription: video editing\n---\nUse ChatCut.",
    )
    .expect("manifest");
    fs::write(source.join("resources").join("guide.md"), "guide").expect("resource");
    let staging = temp.path().join("staging");

    let prepared = prepare_source(
        &SkillInstallSource::LocalDirectory {
            path: source.to_string_lossy().to_string(),
        },
        &staging,
        StagingLimits::LOCAL_INSTALL,
    )
    .await
    .expect("prepare external source");

    assert_eq!(prepared.candidates.len(), 1);
    assert_eq!(prepared.candidates[0].relative_path, ".");
    assert!(source.join("SKILL.md").is_file());
    assert!(prepared.candidates[0].path.join("SKILL.md").is_file());
}

#[test]
fn zip_slip_is_rejected() {
    let temp = tempfile::tempdir().expect("tempdir");
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .start_file("../escape.txt", zip::write::SimpleFileOptions::default())
        .expect("zip entry");
    writer.write_all(b"bad").expect("zip content");
    let bytes = writer.finish().expect("finish").into_inner();
    assert!(matches!(
        extract_archive_bytes(&bytes, &temp.path().join("out"), LOCAL),
        Err(SkillInstallError::UnsafePath)
    ));
}

pub(super) const LOCAL: StagingLimits = StagingLimits::LOCAL_INSTALL;
/// 文件数维度的小上限注入（Q-75 起真实上限 5 万，现场生成会拖慢单测）：字节上限沿用本地预设。
const FEW_FILES: StagingLimits = StagingLimits {
    max_files: 3,
    ..LOCAL
};
const MAX_FILE_COUNT: usize = FEW_FILES.max_files;

/// 现场生成虚构 zip：`dirs` 个目录条目 + `files` 个空文件 `fNNNN.txt`（总体积远低于字节上限）。
fn fake_zip(dirs: usize, files: usize) -> Vec<u8> {
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..dirs {
        writer
            .add_directory(format!("d{index:04}/"), options)
            .expect("zip dir");
    }
    for index in 0..files {
        writer
            .start_file(format!("f{index:04}.txt"), options)
            .expect("zip entry");
    }
    let bytes = writer.finish().expect("finish").into_inner();
    assert!((bytes.len() as u64) < LOCAL.max_archive_bytes);
    bytes
}

/// 现场生成虚构目录：`files` 个空文件 `fNNNN.txt`。
fn fake_dir(files: usize) -> tempfile::TempDir {
    let temp = tempfile::tempdir().expect("tempdir");
    for index in 0..files {
        fs::write(temp.path().join(format!("f{index:04}.txt")), b"").expect("file");
    }
    temp
}

#[test]
fn local_preset_file_count_is_50000() {
    assert_eq!(LOCAL.max_files, 50_000);
    assert_eq!(
        LOCAL.max_files,
        crate::security::skill_install::SKILL_MAX_FILES
    );
}

#[test]
fn zip_with_exactly_max_entries_is_accepted() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bytes = fake_zip(0, MAX_FILE_COUNT);
    extract_archive_bytes(&bytes, &temp.path().join("out"), FEW_FILES).expect("3 entries fit");
}

#[test]
fn zip_with_one_entry_over_max_is_rejected() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bytes = fake_zip(0, MAX_FILE_COUNT + 1);
    assert!(matches!(
        extract_archive_bytes(&bytes, &temp.path().join("out"), FEW_FILES),
        Err(SkillInstallError::TooManyFiles)
    ));
}

#[test]
fn zip_directory_entries_count_toward_max_entries() {
    let temp = tempfile::tempdir().expect("tempdir");
    let fits = fake_zip(1, MAX_FILE_COUNT - 1);
    extract_archive_bytes(&fits, &temp.path().join("fits"), FEW_FILES).expect("1 dir + 2 files");
    let over = fake_zip(1, MAX_FILE_COUNT);
    assert!(matches!(
        extract_archive_bytes(&over, &temp.path().join("over"), FEW_FILES),
        Err(SkillInstallError::TooManyFiles)
    ));
}

#[test]
fn directory_copy_with_exactly_max_files_is_accepted() {
    let source = fake_dir(MAX_FILE_COUNT);
    let out = tempfile::tempdir().expect("tempdir");
    copy_directory_limited(source.path(), out.path(), FEW_FILES).expect("3 files fit");
}

#[test]
fn directory_copy_with_one_file_over_max_is_rejected() {
    let source = fake_dir(MAX_FILE_COUNT + 1);
    let out = tempfile::tempdir().expect("tempdir");
    assert!(matches!(
        copy_directory_limited(source.path(), out.path(), FEW_FILES),
        Err(SkillInstallError::TooManyFiles)
    ));
}

// ---- 缩小 limits 测检查逻辑（不生成大数据） ----

/// 缩小的上限：3 个条目 / 单文件 4 字节 / 解包总量 10 字节；压缩包大小不设限。
const TINY: StagingLimits = StagingLimits {
    max_files: 3,
    max_archive_bytes: u64::MAX,
    max_expanded_bytes: 10,
    max_single_file_bytes: 4,
    max_compression_ratio: None,
};

/// 现场生成虚构 zip：按顺序写入 `fNNNN.txt`，内容为对应长度的 `x`。
pub(super) fn sized_zip(sizes: &[usize]) -> Vec<u8> {
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (index, size) in sizes.iter().enumerate() {
        writer
            .start_file(format!("f{index:04}.txt"), options)
            .expect("zip entry");
        writer.write_all(&vec![b'x'; *size]).expect("zip content");
    }
    writer.finish().expect("finish").into_inner()
}

/// 现场生成虚构目录：按顺序写入 `fNNNN.txt`，内容为对应长度的 `x`。
fn sized_dir(sizes: &[usize]) -> tempfile::TempDir {
    let temp = tempfile::tempdir().expect("tempdir");
    for (index, size) in sizes.iter().enumerate() {
        fs::write(
            temp.path().join(format!("f{index:04}.txt")),
            vec![b'x'; *size],
        )
        .expect("file");
    }
    temp
}

pub(super) fn extract_tiny(bytes: &[u8], limits: StagingLimits) -> Result<(), SkillInstallError> {
    let temp = tempfile::tempdir().expect("tempdir");
    extract_archive_bytes(bytes, &temp.path().join("out"), limits).map(|_| ())
}

fn copy_tiny(sizes: &[usize]) -> Result<(), SkillInstallError> {
    let source = sized_dir(sizes);
    let out = tempfile::tempdir().expect("tempdir");
    copy_directory_limited(source.path(), out.path(), TINY).map(|_| ())
}

#[test]
fn scaled_zip_limits_accept_exact_and_reject_one_over() {
    // 恰好等于上限：3 个条目、单文件 4 字节、总量 4+4+2=10 字节。
    extract_tiny(&sized_zip(&[4, 4, 2]), TINY).expect("exact limits fit");
    assert!(matches!(
        extract_tiny(&sized_zip(&[1, 1, 1, 1]), TINY),
        Err(SkillInstallError::TooManyFiles)
    ));
    assert!(matches!(
        extract_tiny(&sized_zip(&[5]), TINY),
        Err(SkillInstallError::FileTooLarge)
    ));
    assert!(matches!(
        extract_tiny(&sized_zip(&[4, 4, 3]), TINY),
        Err(SkillInstallError::ExpandedSizeTooLarge)
    ));
}

#[test]
fn scaled_archive_byte_limit_accepts_exact_and_rejects_one_over() {
    let bytes = sized_zip(&[1]);
    let exact = StagingLimits {
        max_archive_bytes: bytes.len() as u64,
        ..TINY
    };
    extract_tiny(&bytes, exact).expect("archive size equal to limit fits");
    let under = StagingLimits {
        max_archive_bytes: bytes.len() as u64 - 1,
        ..TINY
    };
    assert!(matches!(
        extract_tiny(&bytes, under),
        Err(SkillInstallError::ArchiveTooLarge)
    ));
}

#[test]
fn scaled_local_zip_file_is_streamed_with_byte_limit() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bytes = sized_zip(&[1]);
    let path = temp.path().join("fake.zip");
    fs::write(&path, &bytes).expect("zip file");
    let open = || std::io::BufReader::new(fs::File::open(&path).expect("open"));
    let exact = StagingLimits {
        max_archive_bytes: bytes.len() as u64,
        ..TINY
    };
    extract_archive_limited(open(), bytes.len() as u64, &temp.path().join("a"), exact)
        .expect("exact");
    let under = StagingLimits {
        max_archive_bytes: bytes.len() as u64 - 1,
        ..TINY
    };
    assert!(matches!(
        extract_archive_limited(open(), bytes.len() as u64, &temp.path().join("b"), under),
        Err(SkillInstallError::ArchiveTooLarge)
    ));
}

#[test]
fn scaled_directory_copy_limits_accept_exact_and_reject_one_over() {
    copy_tiny(&[4, 4, 2]).expect("exact limits fit");
    assert!(matches!(
        copy_tiny(&[1, 1, 1, 1]),
        Err(SkillInstallError::TooManyFiles)
    ));
    assert!(matches!(
        copy_tiny(&[5]),
        Err(SkillInstallError::FileTooLarge)
    ));
    assert!(matches!(
        copy_tiny(&[4, 4, 3]),
        Err(SkillInstallError::ExpandedSizeTooLarge)
    ));
}

#[test]
fn nested_skill_manifests_are_ambiguous() {
    let temp = tempfile::tempdir().expect("tempdir");
    fs::create_dir_all(temp.path().join("nested")).expect("mkdir");
    fs::write(temp.path().join(SKILL_MANIFEST), "---\nname: root\n---").expect("root");
    fs::write(
        temp.path().join("nested").join(SKILL_MANIFEST),
        "---\nname: nested\n---",
    )
    .expect("nested");
    let table = digest_directory(temp.path()).expect("table");
    assert!(matches!(
        discover_candidates(temp.path(), &table),
        Err(SkillInstallError::ManifestAmbiguous)
    ));
}

/// 解包 / 复制时顺手建的摘要表必须与事后重读一遍的结果一致（单遍哈希不改变结果）。
#[test]
fn single_pass_tables_match_full_rescan() {
    let temp = tempfile::tempdir().expect("tempdir");
    let out = temp.path().join("zip");
    let table = extract_archive_bytes(&sized_zip(&[3, 0, 7]), &out, LOCAL).expect("zip");
    assert_eq!(table, digest_directory(&out).expect("rescan zip"));

    let source = sized_dir(&[5, 1]);
    let copied = temp.path().join("copy");
    fs::create_dir_all(&copied).expect("copy dir");
    let table = copy_directory_limited(source.path(), &copied, LOCAL).expect("copy");
    assert_eq!(table, digest_directory(&copied).expect("rescan copy"));
}

#[test]
fn candidates_are_derived_from_table_with_subtree_hash() {
    let temp = tempfile::tempdir().expect("tempdir");
    let demo = temp.path().join("pkg").join("demo");
    fs::create_dir_all(&demo).expect("mkdir");
    fs::write(demo.join(SKILL_MANIFEST), "---\nname: demo\n---").expect("manifest");
    fs::write(demo.join("run.sh"), "FAKE-1").expect("script");
    fs::write(temp.path().join("README.md"), "FAKE-2").expect("readme");
    let table = digest_directory(temp.path()).expect("table");
    let candidates = discover_candidates(temp.path(), &table).expect("candidates");
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].relative_path, "pkg/demo");
    assert_eq!(candidates[0].path, demo);
    assert_eq!(candidates[0].files.len(), 2);
    assert_eq!(candidates[0].risks.len(), 1);
    let alone = digest_directory(&demo).expect("alone");
    assert_eq!(
        candidates[0].candidate_hash,
        subtree_hash(&alone, ROOT_RELATIVE)
    );
}
