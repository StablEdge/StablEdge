use std::path::{Path, PathBuf};

use super::{extension_patterns, initial_location, InitialLocation, NativeFileDialogKind};

fn owned(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

#[test]
fn extensions_match_either_case() {
    assert_eq!(
        extension_patterns(&owned(&["png", ".JPG", "mp4"])),
        owned(&["*.[pP][nN][gG]", "*.[jJ][pP][gG]", "*.[mM][pP]4"])
    );
}

#[test]
fn compound_extension_keeps_the_dot() {
    assert_eq!(
        extension_patterns(&owned(&["tar.gz"])),
        owned(&["*.[tT][aA][rR].[gG][zZ]"])
    );
}

#[test]
fn star_means_any_file_and_duplicates_collapse() {
    assert_eq!(
        extension_patterns(&owned(&["*", "", "PNG", "png"])),
        owned(&["*", "*.[pP][nN][gG]"])
    );
}

#[test]
fn extensions_with_glob_characters_are_dropped() {
    assert_eq!(
        extension_patterns(&owned(&["a[b", "x?", "md"])),
        owned(&["*.[mM][dD]"])
    );
}

#[test]
fn directory_default_opens_that_directory() {
    let location = initial_location(Some("/home/u/docs"), true, |_| true);
    assert_eq!(
        location,
        Some(InitialLocation {
            folder: Some(PathBuf::from("/home/u/docs")),
            name: None,
        })
    );
}

#[test]
fn file_default_opens_its_folder_and_prefills_name_only_for_save() {
    let not_dir = |_: &Path| false;
    assert_eq!(
        initial_location(Some("/home/u/a.zip"), true, not_dir),
        Some(InitialLocation {
            folder: Some(PathBuf::from("/home/u")),
            name: Some("a.zip".to_owned()),
        })
    );
    assert_eq!(
        initial_location(Some("/home/u/a.zip"), false, not_dir),
        Some(InitialLocation {
            folder: Some(PathBuf::from("/home/u")),
            name: None,
        })
    );
}

#[test]
fn bare_file_name_only_prefills_for_save() {
    let not_dir = |_: &Path| false;
    assert_eq!(
        initial_location(Some("logs.zip"), true, not_dir),
        Some(InitialLocation {
            folder: None,
            name: Some("logs.zip".to_owned()),
        })
    );
    assert_eq!(initial_location(Some("logs.zip"), false, not_dir), None);
}

#[test]
fn empty_default_means_no_location() {
    assert_eq!(initial_location(None, true, |_| true), None);
    assert_eq!(initial_location(Some("  "), true, |_| true), None);
}

#[test]
fn kinds_map_to_flags() {
    assert!(NativeFileDialogKind::OpenFiles.multiple());
    assert!(NativeFileDialogKind::OpenDirectories.multiple());
    assert!(NativeFileDialogKind::OpenDirectories.directory());
    assert!(!NativeFileDialogKind::OpenFile.directory());
    assert!(NativeFileDialogKind::Save.save());
    assert!(!NativeFileDialogKind::Save.multiple());
}

#[test]
fn request_deserializes_from_the_frontend_shape() {
    let request: super::NativeFileDialogRequest = serde_json::from_str(
        r#"{"kind":"openDirectories","title":null,"defaultPath":"/tmp","filters":[{"name":"Images","extensions":["png"]}]}"#,
    )
    .expect("request");
    assert_eq!(request.kind, NativeFileDialogKind::OpenDirectories);
    assert_eq!(request.default_path.as_deref(), Some("/tmp"));
    assert_eq!(request.filters[0].extensions, owned(&["png"]));
}
