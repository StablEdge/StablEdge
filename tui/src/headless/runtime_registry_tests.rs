use std::cmp::Ordering;
use std::path::{Path, PathBuf};

use super::*;

fn runtime(path: &str, version: &str, source: Source, at: &str) -> Runtime {
    Runtime {
        path: PathBuf::from(path),
        version: version.to_owned(),
        source,
        updated_at: at.to_owned(),
    }
}

const T1: &str = "2026-12-17T01:00:00Z";
const T2: &str = "2026-12-17T02:00:00Z";

#[test]
fn file_lives_under_the_flavor_data_dir() {
    let path = registry_path(Path::new("base"));
    assert_eq!(path, Path::new("base").join(DATA_DIR_NAME).join(FILE_NAME));
    assert_eq!(FILE_NAME, "terminal-runtimes.json");
}

#[test]
fn wire_format_is_the_agreed_one() {
    let text = r#"{"schema":1,"runtimes":[{"path":"C:/t/stabledge-tui.exe","version":"0.4.7","source":"npm","updatedAt":"2026-12-17T01:00:00Z"}]}"#;
    let parsed = parse(text);
    assert_eq!(
        parsed,
        vec![runtime("C:/t/stabledge-tui.exe", "0.4.7", Source::Npm, T1)]
    );
    let back = serde_json::to_value(&parsed[0]).unwrap();
    let keys: Vec<&str> = back
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys.len(), 4, "只许路径、版本、来源、更新时间四个字段");
    for key in ["path", "version", "source", "updatedAt"] {
        assert!(keys.contains(&key), "{key}");
    }
    assert_eq!(back["source"], "npm");
}

#[test]
fn unreadable_or_newer_files_count_as_empty() {
    assert!(parse("").is_empty());
    assert!(parse("not json").is_empty());
    assert!(parse(r#"{"schema":2,"runtimes":[]}"#).is_empty());
    assert!(is_newer_schema(r#"{"schema":2}"#));
    assert!(!is_newer_schema(r#"{"schema":1}"#));
    assert!(!is_newer_schema("garbage"));
    assert!(parse(r#"{"schema":1}"#).is_empty());
}

#[test]
fn source_comes_from_the_npm_launcher_or_sticks() {
    assert_eq!(source_for(true, None), Source::Npm);
    assert_eq!(source_for(true, Some(Source::Zip)), Source::Npm);
    assert_eq!(source_for(false, Some(Source::Npm)), Source::Npm);
    assert_eq!(source_for(false, None), Source::Zip);
    assert_eq!(source_for(false, Some(Source::Zip)), Source::Zip);
    assert!(crate::update::is_npm_source(Some(" NPM ")));
    assert!(!crate::update::is_npm_source(Some("terminal_zip")));
    assert!(!crate::update::is_npm_source(None));
}

#[test]
fn upsert_replaces_the_same_program_and_drops_missing_ones() {
    let list = vec![
        runtime("a/stabledge-tui.exe", "0.4.6", Source::Zip, T1),
        runtime("gone/stabledge-tui.exe", "0.4.6", Source::Npm, T1),
        runtime("b/stabledge-tui.exe", "0.4.7", Source::Npm, T1),
    ];
    let entry = runtime("a/stabledge-tui.exe", "0.4.7", Source::Zip, T2);
    let out = upsert(list, entry.clone(), |path| !path.starts_with("gone"));
    assert_eq!(out.len(), 2);
    assert_eq!(out[0].path, PathBuf::from("b/stabledge-tui.exe"));
    assert_eq!(out[1], entry);
}

#[cfg(windows)]
#[test]
fn windows_paths_match_case_insensitively() {
    let list = vec![runtime(r"C:\T\STABLEDGE-TUI.EXE", "0.4.6", Source::Zip, T1)];
    let entry = runtime(r"c:\t\stabledge-tui.exe", "0.4.7", Source::Zip, T2);
    assert_eq!(upsert(list, entry, |_| true).len(), 1);
}

#[test]
fn versions_compare_numerically_with_prereleases_below_releases() {
    assert_eq!(compare_versions("0.4.10", "0.4.9"), Ordering::Greater);
    assert_eq!(compare_versions("0.4.7", "0.4.7"), Ordering::Equal);
    assert_eq!(compare_versions("0.4.7", "0.4.7-beta.1"), Ordering::Greater);
    assert_eq!(
        compare_versions("0.4.7-beta.1", "0.4.7-beta.2"),
        Ordering::Less
    );
    assert_eq!(compare_versions("0.5", "0.4.9"), Ordering::Greater);
    assert_eq!(compare_versions("1.0.0", "1.0"), Ordering::Equal);
}

#[test]
fn choose_prefers_the_gui_version_then_the_newest() {
    let list = vec![
        runtime("old", "0.4.6", Source::Zip, T2),
        runtime("same-early", "0.4.7", Source::Zip, T1),
        runtime("same-late", "0.4.7", Source::Npm, T2),
        runtime("new", "0.4.8", Source::Npm, T1),
        runtime("gone", "0.4.7", Source::Npm, "2027-01-01T00:00:00Z"),
    ];
    let exists = |path: &Path| path != Path::new("gone");
    let gui = choose(&list, Some("0.4.7"), exists).unwrap();
    assert_eq!(gui.path, PathBuf::from("same-late"));
    let newest = choose(&list, Some("0.4.5"), exists).unwrap();
    assert_eq!(newest.path, PathBuf::from("new"));
    assert_eq!(
        choose(&list, None, exists).unwrap().path,
        PathBuf::from("new")
    );
    assert!(choose(&list, Some("0.4.7"), |_| false).is_none());
    assert!(choose(&[], None, |_| true).is_none());
}

#[test]
fn refresh_writes_a_readable_file_and_keeps_newer_schemas() {
    let dir = std::env::temp_dir().join(format!(
        "stabledge-runtime-registry-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or_default()
    ));
    let registry = dir.join(FILE_NAME);
    let exe = std::env::current_exe().unwrap();
    refresh_self(&registry, &exe, "0.4.7").unwrap();
    let first = load(&registry);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].path, exe);
    assert_eq!(first[0].version, "0.4.7");
    refresh_self(&registry, &exe, "0.4.8").unwrap();
    let second = load(&registry);
    assert_eq!(second.len(), 1);
    assert_eq!(second[0].version, "0.4.8");
    let newer = r#"{"schema":9,"runtimes":[]}"#;
    std::fs::write(&registry, newer).unwrap();
    refresh_self(&registry, &exe, "0.4.9").unwrap();
    assert_eq!(std::fs::read_to_string(&registry).unwrap(), newer);
    let _ = std::fs::remove_dir_all(&dir);
}
