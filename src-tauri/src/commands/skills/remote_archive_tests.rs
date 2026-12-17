//! Q-81：下载临时归档的清理、阻塞解包的成功 / 失败 / panic 路径。zip 全部现场构造，不联网。

use super::*;
use crate::security::archive_extract::test_support::build_zip;
use zip::CompressionMethod;

const OP_CODE: &str = "DOMAIN_OP_FAILED";

fn op_err(message: String) -> SerializableError {
    SerializableError::new(OP_CODE, message)
}

fn step_err(step: &str, message: String) -> SerializableError {
    SerializableError::new(OP_CODE, format!("{step}: {message}"))
}

fn entry_count(root: &Path) -> usize {
    std::fs::read_dir(root).map(|dir| dir.count()).unwrap_or(0)
}

fn archive_with(root: &Path, bytes: &[u8]) -> TempArchive {
    let archive = TempArchive::create_in(root).expect("temp archive");
    std::fs::write(archive.path(), bytes).expect("write archive");
    archive
}

fn skill_zip() -> Vec<u8> {
    build_zip(
        &[
            ("SKILL.md", b"---\nname: demo\n---\n".to_vec()),
            ("ref/a.md", b"a".to_vec()),
        ],
        CompressionMethod::Deflated,
    )
}

#[test]
fn temp_archive_lives_under_cache_skill_install_and_drop_removes_it() {
    let user_root = tempfile::tempdir().expect("tempdir");
    let archive = TempArchive::create(user_root.path()).expect("temp archive");
    let parent = archive.path().parent().expect("parent").to_path_buf();
    let staging_root = user_root.path().join("cache").join("skill_install");
    // 必须是 staging 根的直接子目录、`dl-` 前缀：崩溃残留才在启动清理的覆盖范围内。
    assert_eq!(parent.parent(), Some(staging_root.as_path()));
    let name = parent.file_name().and_then(|n| n.to_str()).expect("name");
    assert!(name.starts_with(TEMP_DIR_PREFIX));
    std::fs::write(archive.path(), b"partial").expect("write");
    drop(archive);
    assert!(!parent.exists(), "临时目录必须随守卫删除");
    assert_eq!(entry_count(&staging_root), 0);
}

#[test]
fn oversized_download_maps_to_skill_install_code_and_others_to_domain_error() {
    let error = download_error(SkillInstallError::ArchiveTooLarge).into_command_error(op_err);
    assert_eq!(error.code, "SKILL_INSTALL_ARCHIVE_TOO_LARGE");
    let error = download_error(SkillInstallError::DownloadFailed).into_command_error(op_err);
    assert_eq!(error.code, OP_CODE);
    let io = std::io::Error::other("disk full");
    let error = download_error(SkillInstallError::Io(io)).into_command_error(op_err);
    assert_eq!(error.code, OP_CODE);
    assert!(error.message.contains("disk full"));
}

#[tokio::test]
async fn blocking_extract_installs_package_and_removes_temp_archive() {
    let cache = tempfile::tempdir().expect("cache");
    let skills = tempfile::tempdir().expect("skills");
    let archive = archive_with(cache.path(), &skill_zip());
    let dest = skills.path().join("demo");
    let target = dest.clone();
    run_blocking(archive, op_err, move |path| {
        extract_zip_file_atomic_or(path, &target, "install.extract", step_err)
    })
    .await
    .expect("extract");
    assert!(dest.join("SKILL.md").exists());
    assert!(dest.join("ref").join("a.md").exists());
    assert_eq!(entry_count(cache.path()), 0, "临时归档必须删除");
}

#[tokio::test]
async fn corrupt_archive_fails_in_blocking_task_without_touching_destination() {
    let cache = tempfile::tempdir().expect("cache");
    let skills = tempfile::tempdir().expect("skills");
    let dest = skills.path().join("demo");
    std::fs::create_dir_all(&dest).expect("old dest");
    std::fs::write(dest.join("old.txt"), b"old").expect("old file");
    let archive = archive_with(cache.path(), b"definitely not a zip");
    let target = dest.clone();
    let error = run_blocking(archive, op_err, move |path| {
        extract_zip_file_atomic_or(path, &target, "install.extract", step_err)
    })
    .await
    .expect_err("corrupt archive");
    assert_eq!(error.code, "SKILL_INSTALL_SOURCE_INVALID");
    assert_eq!(
        std::fs::read(dest.join("old.txt")).expect("old kept"),
        b"old"
    );
    assert_eq!(entry_count(skills.path()), 1, "staging / backup 不得残留");
    assert_eq!(entry_count(cache.path()), 0, "临时归档必须删除");
}

/// 本地构造的响应（不发网络请求）：`content_length` 即 body 长度。
fn response(body: Vec<u8>) -> reqwest::Response {
    reqwest::Response::from(axum::http::Response::new(body))
}

fn staging_entries(user_root: &Path) -> usize {
    entry_count(&user_root.join("cache").join("skill_install"))
}

#[tokio::test]
async fn marketplace_archive_streams_to_file_and_installs_atomically() {
    let user_root = tempfile::tempdir().expect("user root");
    let dest = user_root.path().join("skills").join("user").join("demo");
    install_marketplace_archive(user_root.path(), response(skill_zip()), dest.clone())
        .await
        .expect("install");
    assert!(dest.join("SKILL.md").exists());
    assert!(dest.join("ref").join("a.md").exists());
    assert_eq!(staging_entries(user_root.path()), 0, "临时归档必须删除");
}

#[tokio::test]
async fn marketplace_corrupt_body_fails_in_blocking_extract_and_cleans_up() {
    let user_root = tempfile::tempdir().expect("user root");
    let dest = user_root.path().join("skills").join("user").join("demo");
    let body = b"not a zip".to_vec();
    let error = install_marketplace_archive(user_root.path(), response(body), dest.clone())
        .await
        .expect_err("corrupt");
    assert_eq!(error.code, "SKILL_INSTALL_SOURCE_INVALID");
    assert!(!dest.exists());
    assert_eq!(staging_entries(user_root.path()), 0);
}

#[tokio::test]
async fn marketplace_empty_body_is_download_read_error() {
    let user_root = tempfile::tempdir().expect("user root");
    let dest = user_root.path().join("demo");
    let error = install_marketplace_archive(user_root.path(), response(Vec::new()), dest)
        .await
        .expect_err("empty body");
    assert_eq!(
        error.code,
        crate::commands::skills::types::codes::MARKETPLACE_OP_FAILED
    );
    assert!(error
        .message
        .starts_with("skill_marketplace_install.download_read: "));
    assert_eq!(staging_entries(user_root.path()), 0);
}

#[tokio::test]
async fn download_over_limit_aborts_and_removes_temp_file() {
    let cache = tempfile::tempdir().expect("cache");
    let archive = TempArchive::create_in(cache.path()).expect("temp archive");
    let body = skill_zip();
    let limit = body.len() as u64 - 1;
    let Err(error) = download_response(response(body), &archive, limit).await else {
        panic!("over limit must abort");
    };
    let error = error.into_command_error(op_err);
    assert_eq!(error.code, "SKILL_INSTALL_ARCHIVE_TOO_LARGE");
    assert!(!archive.path().exists(), "半截文件必须删除");
    drop(archive);
    assert_eq!(entry_count(cache.path()), 0);
}

#[tokio::test]
async fn download_equal_to_limit_keeps_full_file() {
    let cache = tempfile::tempdir().expect("cache");
    let archive = TempArchive::create_in(cache.path()).expect("temp archive");
    let body = skill_zip();
    let limit = body.len() as u64;
    let Ok(written) = download_response(response(body.clone()), &archive, limit).await else {
        panic!("equal to limit must fit");
    };
    assert_eq!(written, limit);
    assert_eq!(std::fs::read(archive.path()).expect("archive"), body);
}

#[tokio::test]
async fn work_error_is_returned_and_temp_archive_removed() {
    let cache = tempfile::tempdir().expect("cache");
    let archive = archive_with(cache.path(), b"zip");
    let result: Result<(), SerializableError> = run_blocking(archive, op_err, |path| {
        assert!(path.exists(), "解包时临时归档必须还在");
        Err(op_err("swap failed".to_string()))
    })
    .await;
    let error = result.expect_err("work error");
    assert_eq!(error.message, "swap failed");
    assert_eq!(entry_count(cache.path()), 0);
}

#[tokio::test]
async fn panic_inside_blocking_task_becomes_error_and_still_cleans_up() {
    let cache = tempfile::tempdir().expect("cache");
    let archive = archive_with(cache.path(), b"zip");
    let result: Result<(), SerializableError> =
        run_blocking(archive, op_err, |_| panic!("extract crashed midway")).await;
    let error = result.expect_err("panic must not propagate");
    assert_eq!(error.code, OP_CODE);
    assert!(error.message.contains("解包任务异常中止"));
    assert_eq!(entry_count(cache.path()), 0, "panic 展开时临时归档也要删除");
}
