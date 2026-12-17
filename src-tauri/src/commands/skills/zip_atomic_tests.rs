//! 市场安装原子解包的上限测试（Q136-A7）。zip 全部现场构造，内容是无意义占位字节。

use super::*;
use crate::security::archive_extract::test_support::{build_zip, zeros_entry};
use zip::CompressionMethod;

/// 文件数维度的小上限注入（Q-75 起真实值 5 万）：字节上限沿用本地预设。
const FEW_FILES: StagingLimits = StagingLimits {
    max_files: 3,
    ..StagingLimits::LOCAL_INSTALL
};

/// `count` 个空文件。
pub(crate) fn entries_zip(count: usize) -> Vec<u8> {
    let entries: Vec<(String, Vec<u8>)> = (0..count)
        .map(|index| (format!("pkg/f{index:05}.txt"), Vec::new()))
        .collect();
    let borrowed: Vec<(&str, Vec<u8>)> = entries
        .iter()
        .map(|(name, content)| (name.as_str(), content.clone()))
        .collect();
    build_zip(&borrowed, CompressionMethod::Stored)
}

/// `prefix` 目录下一份 SKILL.md 加一个高压缩比条目。
pub(crate) fn bomb_zip(prefix: &str) -> Vec<u8> {
    let manifest = format!("{prefix}SKILL.md");
    let payload = format!("{prefix}zeros.bin");
    build_zip(
        &[
            (manifest.as_str(), b"---\nname: demo\n---\n".to_vec()),
            (payload.as_str(), zeros_entry()),
        ],
        CompressionMethod::Deflated,
    )
}

/// Q-81 起生产只从磁盘归档解包：把现场构造的字节写进与 `dest` 不同目录的临时文件再解，
/// 这样 `assert_untouched` 对 `dest` 父目录的残留检查不受影响。
fn extract_zip_atomic_with_limits(
    bytes: &[u8],
    dest: &Path,
    limits: StagingLimits,
) -> Result<(), ZipInstallError> {
    let archive_dir = tempfile::tempdir().expect("archive dir");
    let archive = archive_dir.path().join("archive.zip");
    std::fs::write(&archive, bytes).expect("write archive");
    extract_zip_file_atomic_with_limits(&archive, dest, limits)
}

fn extract_zip_atomic(bytes: &[u8], dest: &Path) -> Result<(), ZipInstallError> {
    extract_zip_atomic_with_limits(bytes, dest, StagingLimits::LOCAL_INSTALL)
}

fn package_code(error: ZipInstallError) -> &'static str {
    match error {
        ZipInstallError::Package(error) => error.code(),
        ZipInstallError::Operation(message) => panic!("expected package error, got {message}"),
    }
}

fn seed_old_copy(dest: &Path) {
    std::fs::create_dir_all(dest).expect("old dest");
    std::fs::write(dest.join("old.txt"), b"old").expect("old file");
}

fn assert_untouched(parent: &Path, dest: &Path) {
    assert_eq!(
        std::fs::read(dest.join("old.txt")).expect("old kept"),
        b"old"
    );
    let leftovers: Vec<_> = std::fs::read_dir(parent)
        .expect("parent")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name())
        .filter(|name| name != "demo")
        .collect();
    assert!(
        leftovers.is_empty(),
        "staging / backup 不得残留: {leftovers:?}"
    );
}

#[test]
fn normal_package_replaces_destination() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let bytes = build_zip(
        &[
            ("SKILL.md", b"---\nname: demo\n---\n".to_vec()),
            ("ref/a.md", b"a".to_vec()),
        ],
        CompressionMethod::Deflated,
    );
    extract_zip_atomic(&bytes, &dest).expect("normal package");
    assert!(dest.join("SKILL.md").exists());
    assert!(dest.join("ref").join("a.md").exists());
    assert!(!dest.join("old.txt").exists());
}

#[test]
fn entries_equal_to_limit_replace_destination() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let bytes = entries_zip(FEW_FILES.max_files);
    extract_zip_atomic_with_limits(&bytes, &dest, FEW_FILES).expect("3 entries fit");
    assert!(!dest.join("old.txt").exists());
}

#[test]
fn too_many_entries_is_rejected_without_touching_destination() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let bytes = entries_zip(FEW_FILES.max_files + 1);
    let error = extract_zip_atomic_with_limits(&bytes, &dest, FEW_FILES).expect_err("over limit");
    assert_eq!(package_code(error), "SKILL_INSTALL_TOO_MANY_FILES");
    assert_untouched(temp.path(), &dest);
}

#[test]
fn high_compression_ratio_is_rejected_without_touching_destination() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let error = extract_zip_atomic(&bomb_zip(""), &dest).expect_err("bomb");
    assert_eq!(
        package_code(error),
        "SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH"
    );
    assert_untouched(temp.path(), &dest);
}

#[test]
fn parent_traversal_entry_rejects_whole_package() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let bytes = build_zip(
        &[
            ("SKILL.md", b"x".to_vec()),
            ("../escape.txt", b"x".to_vec()),
        ],
        CompressionMethod::Stored,
    );
    let error = extract_zip_atomic(&bytes, &dest).expect_err("unsafe path");
    assert_eq!(package_code(error), "SKILL_INSTALL_UNSAFE_PATH");
    assert!(!temp.path().join("escape.txt").exists());
    assert_untouched(temp.path(), &dest);
}

#[test]
fn package_error_maps_to_skill_install_code() {
    let error = ZipInstallError::Package(SkillInstallError::ExpandedSizeTooLarge)
        .into_command_error(|message| SerializableError::new("UNUSED", message));
    assert_eq!(error.code, "SKILL_INSTALL_EXPANDED_TOO_LARGE");
    let error = ZipInstallError::Operation("disk".to_string())
        .into_command_error(|message| SerializableError::new("DOMAIN_OP_FAILED", message));
    assert_eq!(error.code, "DOMAIN_OP_FAILED");
}

fn domain_err(step: &str, message: String) -> SerializableError {
    SerializableError::new("DOMAIN_OP_FAILED", format!("{step}: {message}"))
}

#[test]
fn missing_archive_file_is_operation_error_and_leaves_no_staging() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let missing = tempfile::tempdir().expect("archive dir");
    let archive = missing.path().join("gone.zip");
    let error = extract_zip_file_atomic_or(&archive, &dest, "install.extract", domain_err)
        .expect_err("missing archive");
    assert_eq!(error.code, "DOMAIN_OP_FAILED");
    assert!(error.message.starts_with("install.extract: "));
    assert_untouched(temp.path(), &dest);
}

#[test]
fn command_entry_maps_package_errors_to_skill_install_codes() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("demo");
    seed_old_copy(&dest);
    let archive_dir = tempfile::tempdir().expect("archive dir");
    let archive = archive_dir.path().join("archive.zip");
    std::fs::write(&archive, bomb_zip("")).expect("write archive");
    let error = extract_zip_file_atomic_or(&archive, &dest, "install.extract", domain_err)
        .expect_err("bomb");
    assert_eq!(error.code, "SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH");
    assert_untouched(temp.path(), &dest);
    assert!(archive.exists(), "临时归档由调用方的守卫删除，解包本身不删");
}
