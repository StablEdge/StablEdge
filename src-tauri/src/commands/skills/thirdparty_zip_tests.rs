//! skills.sh 第三方安装解包的上限测试（Q136-A7）。zip 全部现场构造，内容是无意义占位字节。

use super::*;
use crate::commands::skills::zip_atomic::tests::bomb_zip;
use crate::security::archive_extract::test_support::build_zip;
use zip::CompressionMethod;

const MANIFEST: &[u8] = b"---\nname: demo\n---\nbody";
const REPO: StagingLimits = StagingLimits::THIRDPARTY_REPO;
/// 小上限注入：3 个条目 / 单文件 64 字节，其余沿用第三方预设（Q-75 起真实值 5 万 / 128 MiB）。
const SMALL: StagingLimits = StagingLimits {
    max_files: 3,
    max_single_file_bytes: 64,
    ..REPO
};

/// `ExtractedSkill` 没有 `Debug`，用 match 取错误码。
fn package_code(result: Result<ExtractedSkill, ZipInstallError>) -> &'static str {
    match result {
        Ok(_) => panic!("expected package error, got success"),
        Err(ZipInstallError::Package(error)) => error.code(),
        Err(ZipInstallError::Operation(message)) => {
            panic!("expected package error, got {message}")
        }
    }
}

/// `user_dir` 下除了调用前已有的东西，不能多出任何临时目录。
fn assert_no_leftovers(user_dir: &Path) {
    let leftovers: Vec<_> = std::fs::read_dir(user_dir)
        .expect("user dir")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name())
        .collect();
    assert!(leftovers.is_empty(), "临时目录不得残留: {leftovers:?}");
}

#[test]
fn selected_skill_directory_extracts_normally() {
    let bytes = build_zip(
        &[
            ("repo-1/skills/demo/SKILL.md", MANIFEST.to_vec()),
            ("repo-1/skills/demo/ref.md", b"ref".to_vec()),
            ("repo-1/other/big.bin", vec![7; 64 * 1024]),
        ],
        CompressionMethod::Deflated,
    );
    let user_dir = tempfile::tempdir().expect("tempdir");
    let Ok(extracted) = extract_skill_from_zip(&bytes, "demo", user_dir.path(), REPO) else {
        panic!("normal repo zipball must extract");
    };
    assert!(extracted.dir.join("SKILL.md").exists());
    assert!(extracted.dir.join("ref.md").exists());
    assert!(!extracted.dir.join("big.bin").exists());
}

#[test]
fn high_compression_ratio_in_selected_directory_is_rejected() {
    let user_dir = tempfile::tempdir().expect("tempdir");
    let result = extract_skill_from_zip(&bomb_zip("repo-1/demo/"), "demo", user_dir.path(), REPO);
    assert_eq!(
        package_code(result),
        "SKILL_INSTALL_COMPRESSION_RATIO_TOO_HIGH"
    );
    assert_no_leftovers(user_dir.path());
}

fn manifest_of_len(len: usize) -> Vec<u8> {
    let mut manifest = MANIFEST.to_vec();
    manifest.resize(len, b'x');
    manifest
}

#[test]
fn manifest_equal_to_single_file_limit_is_accepted() {
    let manifest = manifest_of_len(SMALL.max_single_file_bytes as usize);
    let bytes = build_zip(
        &[("repo-1/demo/SKILL.md", manifest)],
        CompressionMethod::Stored,
    );
    let user_dir = tempfile::tempdir().expect("tempdir");
    let result = extract_skill_from_zip(&bytes, "demo", user_dir.path(), SMALL);
    assert!(result.is_ok(), "manifest equal to limit must fit");
}

#[test]
fn oversized_manifest_is_rejected_before_parsing() {
    let manifest = manifest_of_len(SMALL.max_single_file_bytes as usize + 1);
    let bytes = build_zip(
        &[("repo-1/demo/SKILL.md", manifest)],
        CompressionMethod::Stored,
    );
    let user_dir = tempfile::tempdir().expect("tempdir");
    let result = extract_skill_from_zip(&bytes, "demo", user_dir.path(), SMALL);
    assert_eq!(package_code(result), "SKILL_INSTALL_FILE_TOO_LARGE");
    assert_no_leftovers(user_dir.path());
}

/// 选中目录里 `extra` 个占位文件加一份 SKILL.md。
fn selected_dir_zip(extra: usize) -> Vec<u8> {
    let mut names: Vec<String> = (0..extra)
        .map(|index| format!("repo-1/demo/f{index:05}.txt"))
        .collect();
    names.push("repo-1/demo/SKILL.md".to_string());
    let entries: Vec<(&str, Vec<u8>)> = names
        .iter()
        .map(|name| (name.as_str(), MANIFEST.to_vec()))
        .collect();
    build_zip(&entries, CompressionMethod::Stored)
}

#[test]
fn selected_entries_equal_to_limit_are_accepted() {
    let bytes = selected_dir_zip(SMALL.max_files - 1);
    let user_dir = tempfile::tempdir().expect("tempdir");
    let result = extract_skill_from_zip(&bytes, "demo", user_dir.path(), SMALL);
    assert!(result.is_ok(), "entries equal to limit must fit");
}

#[test]
fn too_many_selected_entries_are_rejected() {
    let bytes = selected_dir_zip(SMALL.max_files);
    let user_dir = tempfile::tempdir().expect("tempdir");
    let result = extract_skill_from_zip(&bytes, "demo", user_dir.path(), SMALL);
    assert_eq!(package_code(result), "SKILL_INSTALL_TOO_MANY_FILES");
    assert_no_leftovers(user_dir.path());
}

/// Q-81：生产路径从磁盘临时归档读。归档放在与 `user_dir` 不同的目录。
fn write_archive(bytes: &[u8]) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().expect("archive dir");
    let path = dir.path().join("archive.zip");
    std::fs::write(&path, bytes).expect("write archive");
    (dir, path)
}

fn repo_zip() -> Vec<u8> {
    build_zip(
        &[
            ("repo-1/skills/demo/SKILL.md", MANIFEST.to_vec()),
            ("repo-1/skills/demo/ref.md", b"ref".to_vec()),
            ("repo-1/other/big.bin", vec![7; 64 * 1024]),
        ],
        CompressionMethod::Deflated,
    )
}

#[test]
fn file_and_memory_extraction_select_the_same_files() {
    let bytes = repo_zip();
    let (_archive_dir, archive) = write_archive(&bytes);
    let from_file_dir = tempfile::tempdir().expect("tempdir");
    let from_memory_dir = tempfile::tempdir().expect("tempdir");
    let Ok(from_file) = extract_skill_from_file(&archive, "demo", from_file_dir.path(), REPO)
    else {
        panic!("file extraction must succeed");
    };
    let Ok(from_memory) = extract_skill_from_zip(&bytes, "demo", from_memory_dir.path(), REPO)
    else {
        panic!("memory extraction must succeed");
    };
    assert_eq!(from_file.meta.name, from_memory.meta.name);
    for name in ["SKILL.md", "ref.md"] {
        assert_eq!(
            std::fs::read(from_file.dir.join(name)).expect("file copy"),
            std::fs::read(from_memory.dir.join(name)).expect("memory copy"),
        );
    }
    assert!(!from_file.dir.join("big.bin").exists());
}

#[test]
fn install_from_archive_swaps_into_named_directory() {
    let (_archive_dir, archive) = write_archive(&repo_zip());
    let skills = tempfile::tempdir().expect("tempdir");
    let user_dir = skills.path().join("user");
    let Ok(installed) = install_from_archive(&archive, "demo", &user_dir, REPO) else {
        panic!("install must succeed");
    };
    assert_eq!(installed.name, "demo");
    assert_eq!(installed.dir_name, "demo");
    assert_eq!(installed.dest, user_dir.join("demo"));
    assert!(installed.dest.join("SKILL.md").exists());
    let names: Vec<_> = std::fs::read_dir(&user_dir)
        .expect("user dir")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name())
        .collect();
    assert_eq!(
        names,
        vec![std::ffi::OsString::from("demo")],
        "临时目录不得残留"
    );
}

#[test]
fn install_from_archive_rejects_oversized_archive_file() {
    let bytes = repo_zip();
    let (_archive_dir, archive) = write_archive(&bytes);
    let user_dir = tempfile::tempdir().expect("tempdir");
    let tight = StagingLimits {
        max_archive_bytes: bytes.len() as u64 - 1,
        ..REPO
    };
    let Err(error) = install_from_archive(&archive, "demo", user_dir.path(), tight) else {
        panic!("oversized archive must be rejected");
    };
    assert_eq!(error.code, "SKILL_INSTALL_ARCHIVE_TOO_LARGE");
    assert_no_leftovers(user_dir.path());
}

#[test]
fn install_from_archive_reports_missing_skill_as_operation_error() {
    let (_archive_dir, archive) = write_archive(&repo_zip());
    let user_dir = tempfile::tempdir().expect("tempdir");
    let Err(error) = install_from_archive(&archive, "absent", user_dir.path(), REPO) else {
        panic!("missing skill must fail");
    };
    assert_eq!(
        error.code,
        crate::commands::skills::types::codes::THIRDPARTY_OP_FAILED
    );
    assert!(error
        .message
        .starts_with("skill_thirdparty_install.extract: "));
    assert_no_leftovers(user_dir.path());
}
