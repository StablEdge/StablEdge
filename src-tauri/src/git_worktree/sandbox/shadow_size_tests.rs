//! S2 单次快照字节数上限：恰好等于上限放行、超过拒绝、文件数与字节数两个上限各自先触发。

use tempfile::tempdir;

use super::shadow::{ERROR_SHADOW_TOO_LARGE, MAX_NEW_FILES};
use super::shadow_rules::{check_size, MAX_FILE_BYTES};
use super::shadow_size::{check_bytes, check_bytes_with, human_bytes, MAX_SNAPSHOT_BYTES};

const CAP: u64 = 100;

fn sizes(items: &[(&str, u64)]) -> Vec<(String, u64)> {
    items.iter().map(|(p, s)| (p.to_string(), *s)).collect()
}

#[test]
fn exactly_at_cap_passes_and_one_byte_over_fails() {
    let at = sizes(&[("a/x.bin", 60), ("b/y.bin", 40)]);
    assert_eq!(check_bytes_with(at, CAP).unwrap(), CAP);
    let over = sizes(&[("a/x.bin", 60), ("b/y.bin", 41)]);
    let error = check_bytes_with(over, CAP).unwrap_err();
    assert_eq!(error.code, ERROR_SHADOW_TOO_LARGE);
    assert!(
        error.message.contains(&human_bytes(CAP)),
        "{}",
        error.message
    );
    assert!(
        error.message.contains(&human_bytes(CAP + 1)),
        "{}",
        error.message
    );
    // 占用多的目录排前面。
    let a = error.message.find("a/（").unwrap();
    let b = error.message.find("b/（").unwrap();
    assert!(a < b, "{}", error.message);
}

#[test]
fn stops_counting_at_first_overflow() {
    let mut read = 0;
    let items = (0..1000).map(|i| {
        read += 1;
        (format!("d{i}/f"), 30)
    });
    check_bytes_with(items, CAP).unwrap_err();
    assert_eq!(read, 4);
}

#[test]
fn nested_repos_and_oversized_files_do_not_count() {
    let items = sizes(&[
        ("vendor/repo/", CAP * 10),
        ("big.bin", MAX_FILE_BYTES + 1),
        ("root.txt", CAP),
    ]);
    assert_eq!(check_bytes_with(items, CAP).unwrap(), CAP);
    let error = check_bytes_with(sizes(&[("root.txt", CAP + 1)]), CAP).unwrap_err();
    assert!(error.message.contains("(项目根)/"), "{}", error.message);
}

#[test]
fn file_count_cap_triggers_before_bytes() {
    let many: Vec<String> = (0..=MAX_NEW_FILES).map(|i| format!("n/{i}")).collect();
    let error = check_size(&many).unwrap_err();
    assert_eq!(error.code, ERROR_SHADOW_TOO_LARGE);
    // 这么多个空文件字节数为零，字节数上限不会先报。
    let tiny = many.iter().map(|p| (p.clone(), 0));
    assert_eq!(check_bytes_with(tiny, CAP).unwrap(), 0);
}

#[test]
fn byte_cap_triggers_with_few_files() {
    let few: Vec<String> = vec!["media/a.mov".into(), "media/b.mov".into()];
    check_size(&few).unwrap();
    let error = check_bytes_with(few.iter().map(|p| (p.clone(), CAP)), CAP).unwrap_err();
    assert_eq!(error.code, ERROR_SHADOW_TOO_LARGE);
    assert!(error.message.contains("media/"), "{}", error.message);
}

#[test]
fn reads_sizes_from_disk_without_allocating_content() {
    let dir = tempdir().unwrap();
    let file = std::fs::File::create(dir.path().join("x.bin")).unwrap();
    file.set_len(MAX_FILE_BYTES).unwrap();
    let names = vec!["x.bin".to_string(), "missing.bin".to_string()];
    assert_eq!(check_bytes(dir.path(), &names).unwrap(), MAX_FILE_BYTES);
    const { assert!(MAX_SNAPSHOT_BYTES > MAX_FILE_BYTES) };
}

#[test]
fn human_bytes_picks_unit() {
    assert_eq!(human_bytes(512), "512 B");
    assert_eq!(human_bytes(1536), "1.5 KiB");
    assert_eq!(human_bytes(MAX_SNAPSHOT_BYTES), "2.0 GiB");
}
