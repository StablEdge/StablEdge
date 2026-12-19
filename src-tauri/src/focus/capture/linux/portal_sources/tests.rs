//! portal_sources.rs 的单测：恢复请求、存档读写与没开的来源。

use super::*;

#[test]
fn restoring_only_offers_the_kind_that_was_picked() {
    let saved = SavedSource {
        kind: SavedKind::Window,
        restore_token: Some("t-1".into()),
        width: Some(800),
        height: Some(600),
    };
    assert_eq!(
        restore_request(Some(saved)),
        PortalRequest {
            monitor: false,
            window: true,
            restore_token: Some("t-1".into()),
        }
    );
    assert_eq!(
        restore_request(None),
        PortalRequest {
            monitor: true,
            window: true,
            restore_token: None,
        }
    );
}

#[test]
fn saved_sources_round_trip_and_survive_a_broken_file() {
    let dir = tempfile::tempdir().unwrap();
    let mut sources = HashMap::new();
    sources.insert(
        "p-1".to_owned(),
        SavedSource {
            kind: SavedKind::Monitor,
            restore_token: Some("t-2".into()),
            width: None,
            height: None,
        },
    );
    save(dir.path(), &sources).unwrap();
    assert_eq!(load(dir.path()), sources);
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(store_path(dir.path()))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);

    std::fs::write(store_path(dir.path()), b"{not json").unwrap();
    assert!(load(dir.path()).is_empty());
}

#[test]
fn capturing_a_source_that_is_not_open_says_it_is_gone() {
    assert!(matches!(
        capture("never-opened"),
        Err(CaptureError::Gone(_))
    ));
}
