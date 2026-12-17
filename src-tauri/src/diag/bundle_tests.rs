use super::*;
use crate::diag::constants::{ENTRY_STUDIO_PREVIEW_RESIDUE, RESIDUE_SUMMARY_PENDING};
use crate::diag::studio_residue::tests::{pending_marker, write_marker};
use std::collections::BTreeMap;
use tempfile::tempdir;

fn sources(root: &Path) -> BundleSources {
    let logs_dir = root.join("logs");
    let crash_dir = logs_dir.join("crash");
    std::fs::create_dir_all(&crash_dir).expect("mkdir");
    BundleSources {
        logs_dir,
        crash_dir,
        user_root: None,
    }
}

fn read_zip(path: &Path) -> BTreeMap<String, String> {
    let file = std::fs::File::open(path).expect("open zip");
    let mut archive = zip::ZipArchive::new(file).expect("zip archive");
    let mut out = BTreeMap::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).expect("entry");
        let mut text = String::new();
        entry.read_to_string(&mut text).expect("read entry");
        out.insert(entry.name().to_string(), text);
    }
    out
}

#[test]
fn bundle_includes_allowlist_and_excludes_everything_else() {
    let dir = tempdir().expect("tempdir");
    let src = sources(dir.path());
    let logs = &src.logs_dir;
    std::fs::write(
        logs.join(HOST_LOG_FILE),
        "host line Bearer abcdefghijklmnop\nCookie: sid=s3cr3t\nC:\\Users\\alice\\x\n",
    )
    .expect("host.log");
    std::fs::write(
        logs.join(SIDECAR_LOG_FILE),
        "sidecar line api_key=topsecret\n",
    )
    .expect("sidecar.log");
    std::fs::write(logs.join("user.db"), "SQLite format 3").expect("db");
    std::fs::write(logs.join("random.txt"), "not allowlisted").expect("random");
    std::fs::create_dir_all(logs.join("llm-captures")).expect("captures dir");
    std::fs::write(logs.join("llm-captures").join("c.log"), "conversation").expect("capture");
    let history: String = (0..(BUNDLE_MAX_EXIT_RECORDS + 7))
        .map(|i| format!("{{\"n\":{i}}}\n"))
        .collect();
    std::fs::write(logs.join(EXIT_HISTORY_FILE), history).expect("history");
    for i in 0..(BUNDLE_MAX_CRASH_REPORTS + 2) {
        let name = format!("{HOST_PANIC_PREFIX}2025010{i}T000000000Z-0001.{LOG_EXTENSION}");
        std::fs::write(src.crash_dir.join(name), format!("panic {i}")).expect("crash");
    }
    std::fs::write(src.crash_dir.join("other.log"), "not a panic report").expect("other");

    let dest = dir.path().join("out.zip");
    let result = write_bundle(&src, "{\"os_name\":\"Windows 11\"}", &dest).expect("bundle");
    assert_eq!(result.path, dest.to_string_lossy());
    assert!(!partial_path(&dest).exists(), "partial file renamed away");
    assert!(
        result.truncated,
        "exit history was trimmed to the last N lines"
    );

    let entries = read_zip(&dest);
    let names: Vec<&str> = entries.keys().map(String::as_str).collect();
    assert!(names.contains(&ENTRY_ENVIRONMENT));
    assert!(names.contains(&ENTRY_MANIFEST));
    assert!(names.contains(&"logs/host.log"));
    assert!(names.contains(&"logs/sidecar.log"));
    assert!(names.contains(&"logs/exit-history.jsonl"));
    let crash_count = names.iter().filter(|n| n.starts_with("crash/")).count();
    assert_eq!(crash_count, BUNDLE_MAX_CRASH_REPORTS);
    assert!(names.contains(&"crash/host-panic-20250106T000000000Z-0001.log"));
    assert!(!names.contains(&"crash/host-panic-20250100T000000000Z-0001.log"));
    for forbidden in ["user.db", "random.txt", "c.log", "other.log"] {
        assert!(
            !names.iter().any(|n| n.ends_with(forbidden)),
            "{forbidden} must not be bundled: {names:?}"
        );
    }
    let all_text: String = entries.values().cloned().collect();
    for secret in [
        "abcdefghijklmnop",
        "s3cr3t",
        "topsecret",
        "alice",
        "conversation",
    ] {
        assert!(!all_text.contains(secret), "{secret} leaked");
    }
    let history = &entries["logs/exit-history.jsonl"];
    assert_eq!(history.lines().count(), BUNDLE_MAX_EXIT_RECORDS);
    assert!(history.contains(&format!("\"n\":{}", BUNDLE_MAX_EXIT_RECORDS + 6)));
    assert_eq!(result.files.len(), entries.len());
    assert!(entries[ENTRY_MANIFEST].contains("\"skipped\""));
}

#[test]
fn empty_logs_dir_still_writes_environment_and_manifest() {
    let dir = tempdir().expect("tempdir");
    let src = sources(dir.path());
    let dest = dir.path().join("empty.zip");
    let result = write_bundle(&src, "{}", &dest).expect("bundle");
    assert_eq!(
        result.files,
        vec![ENTRY_ENVIRONMENT.to_string(), ENTRY_MANIFEST.to_string()]
    );
    assert!(!result.truncated);
}

#[test]
fn pending_studio_residue_is_bundled_without_paths() {
    let dir = tempdir().expect("tempdir");
    let user_root = dir.path().join("user");
    write_marker(&user_root, &pending_marker());
    let src = BundleSources {
        user_root: Some(user_root.clone()),
        ..sources(dir.path())
    };
    let dest = dir.path().join("residue.zip");
    let result = write_bundle(&src, "{}", &dest).expect("bundle");
    let files = &result.files;
    assert!(files.contains(&ENTRY_STUDIO_PREVIEW_RESIDUE.to_string()));
    let entries = read_zip(&dest);
    let residue = &entries[ENTRY_STUDIO_PREVIEW_RESIDUE];
    assert!(residue.contains(RESIDUE_SUMMARY_PENDING));
    let manifest = &entries[ENTRY_MANIFEST];
    assert!(manifest.contains(ENTRY_STUDIO_PREVIEW_RESIDUE));
    let root_text = user_root.to_string_lossy().into_owned();
    for text in entries.values() {
        assert!(!text.contains(&root_text), "{text}");
        assert!(!text.contains(&root_text.replace('\\', "\\\\")), "{text}");
    }
}

#[test]
fn failed_write_leaves_no_partial_file() {
    let dir = tempdir().expect("tempdir");
    let src = sources(dir.path());
    let dest = dir.path().join("missing-dir").join("out.zip");
    assert!(write_bundle(&src, "{}", &dest).is_err());
    assert!(!partial_path(&dest).exists());
    assert!(!dest.exists());
}

#[test]
fn read_tail_caps_bytes_and_drops_partial_first_line() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("big.log");
    let body: String = (0..100).map(|i| format!("line-{i:03}\n")).collect();
    std::fs::write(&path, &body).expect("write");
    let (text, cut) = read_tail(&path, 50).expect("tail");
    assert!(cut);
    assert!(text.len() <= 50);
    assert!(text.lines().all(|l| l.starts_with("line-") && l.len() == 8));
    assert!(text.ends_with("line-099\n"));
    let (whole, cut) = read_tail(&path, 10_000).expect("whole");
    assert!(!cut);
    assert_eq!(whole, body);
}

#[test]
fn truncate_respects_char_boundaries() {
    let mut text = "日志日志".to_string();
    assert!(truncate_to(&mut text, 4));
    assert_eq!(text, "日");
    let mut short = "ok".to_string();
    assert!(!truncate_to(&mut short, 4));
}

#[test]
fn keep_last_lines_limits_records() {
    let (kept, cut) = keep_last_lines("a\nb\nc\n".to_string(), Some(2));
    assert!(cut);
    assert_eq!(kept, "b\nc\n");
    let (kept, cut) = keep_last_lines("a\n".to_string(), None);
    assert!(!cut);
    assert_eq!(kept, "a\n");
}

#[test]
fn excluded_paths_cover_databases_and_conversation_dirs() {
    assert!(is_excluded(Path::new("logs/user.db")));
    assert!(is_excluded(Path::new("logs/user.DB-wal")));
    assert!(is_excluded(Path::new("logs/llm-captures/a.log")));
    assert!(is_excluded(Path::new("logs/system-prompts/p.txt")));
    assert!(!is_excluded(Path::new("logs/host.log")));
    assert!(!is_excluded(Path::new("logs/crash/host-panic-x.log")));
}
