use super::is_target_untracked;
use crate::git_status::{GitChange, GitChangeKind};

#[test]
fn relative_untracked_target_is_detected() {
    let root = std::path::Path::new("/workspace");
    let target = root.join("AGENTS.md");
    let changes = vec![GitChange {
        path: "AGENTS.md".to_string(),
        status: GitChangeKind::Untracked,
        mtime_ms: None,
    }];
    assert!(is_target_untracked(&changes, root, &target));
}

#[test]
fn tracked_target_is_not_reported_untracked() {
    let root = std::path::Path::new("/workspace");
    let target = root.join("AGENTS.md");
    let changes = vec![GitChange {
        path: target.to_string_lossy().to_string(),
        status: GitChangeKind::Modified,
        mtime_ms: None,
    }];
    assert!(!is_target_untracked(&changes, root, &target));
}
