use super::*;

const LOOSE_DIR_MODE: u32 = 0o775;
const CHILD_MODE: u32 = 0o755;
/// 和本进程有效用户不同的属主（只当比较值，不真去改属主）。
const OTHER_UID_OFFSET: u32 = 1;

fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & MODE_BITS
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

fn own_uid(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().uid()
}

#[test]
fn missing_root_is_created_private() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("StablEdge");
    assert_eq!(secure_with(&root, None), Outcome::Created);
    assert_eq!(mode_of(&root), PRIVATE_DIR_MODE);
}

#[test]
fn loose_own_root_is_tightened_only_at_top_level() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("StablEdge");
    let child = root.join("logs");
    std::fs::create_dir_all(&child).unwrap();
    set_mode(&root, LOOSE_DIR_MODE);
    set_mode(&child, CHILD_MODE);
    let euid = own_uid(&root);
    assert_eq!(
        secure_with(&root, Some(euid)),
        Outcome::Tightened {
            from: LOOSE_DIR_MODE
        }
    );
    assert_eq!(mode_of(&root), PRIVATE_DIR_MODE);
    // 不递归：子目录原样。
    assert_eq!(mode_of(&child), CHILD_MODE);
}

#[test]
fn private_root_is_left_alone() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("StablEdge");
    std::fs::create_dir(&root).unwrap();
    set_mode(&root, PRIVATE_DIR_MODE);
    let euid = own_uid(&root);
    assert_eq!(secure_with(&root, Some(euid)), Outcome::AlreadyPrivate);
}

#[test]
fn root_owned_by_someone_else_is_not_touched() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("StablEdge");
    std::fs::create_dir(&root).unwrap();
    set_mode(&root, LOOSE_DIR_MODE);
    let owner = own_uid(&root);
    let euid = owner.wrapping_add(OTHER_UID_OFFSET);
    assert_eq!(
        secure_with(&root, Some(euid)),
        Outcome::NotOwner { owner, euid }
    );
    assert_eq!(mode_of(&root), LOOSE_DIR_MODE);
}

#[test]
fn unknown_owner_leaves_existing_root_alone() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("StablEdge");
    std::fs::create_dir(&root).unwrap();
    set_mode(&root, LOOSE_DIR_MODE);
    assert_eq!(secure_with(&root, None), Outcome::OwnerUnknown);
    assert_eq!(mode_of(&root), LOOSE_DIR_MODE);
}

#[test]
fn symlinked_root_is_not_followed() {
    let base = tempfile::tempdir().unwrap();
    let target = base.path().join("elsewhere");
    std::fs::create_dir(&target).unwrap();
    set_mode(&target, LOOSE_DIR_MODE);
    let root = base.path().join("StablEdge");
    std::os::unix::fs::symlink(&target, &root).unwrap();
    let euid = own_uid(&target);
    assert_eq!(secure_with(&root, Some(euid)), Outcome::NotDirectory);
    assert_eq!(mode_of(&target), LOOSE_DIR_MODE);
}

#[cfg(target_os = "linux")]
#[test]
fn effective_uid_matches_owner_of_a_fresh_dir() {
    let base = tempfile::tempdir().unwrap();
    assert_eq!(effective_uid(), Some(own_uid(base.path())));
}
