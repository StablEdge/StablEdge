use super::*;

#[cfg(unix)]
use super::private_dir::PRIVATE_DIR_MODE;

/// 一个形状对的调用目录名，测试里拿它当以前的进程留下的目录。
pub(super) const LEFTOVER_NAME: &str = "call-0123456789ab";
/// 不算调用目录的名字：随机部分为空、短一位、长一位、含非十六进制字符、前缀不对、完全无关。
pub(super) const WRONG_SHAPE_NAMES: [&str; 6] = [
    "call-",
    "call-0123456789a",
    "call-0123456789abc",
    "call-0123456789ag",
    "x-0123456789ab",
    "other",
];
pub(super) const DISK_ROOT_MOUNTS: &str = "1 0 8:1 / / rw - ext4 /dev/sda1 rw";
#[cfg(unix)]
const MEMORY_ROOT_MOUNTS: &str = "1 0 0:1 / / rw - tmpfs tmpfs rw";
#[cfg(unix)]
const PERMISSION_BITS: u32 = 0o777;

pub(super) fn private_home(base: &Path) -> CallTempHome {
    CallTempHome::at(Place::Private(Some(base.to_path_buf())))
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & PERMISSION_BITS
}

#[test]
fn system_temp_dir_is_removed_on_drop() {
    let workspace = tempfile::tempdir().unwrap();
    let temp = CallTempHome::at(Place::SystemTemp)
        .create(workspace.path())
        .unwrap();
    let path = temp.path().to_path_buf();
    assert!(path.is_dir());
    drop(temp);
    assert!(!path.exists());
}

/// 取不到本机应用目录时不回落到系统临时目录。
#[test]
fn missing_private_base_fails_closed() {
    let workspace = tempfile::tempdir().unwrap();
    let error = CallTempHome::at(Place::Private(None))
        .create(workspace.path())
        .unwrap_err();
    assert_eq!(error.code(), SkillScriptError::Execution.code());
}

#[test]
fn private_call_dir_lives_under_the_base_and_is_removed_on_drop() {
    let tmp = tempfile::tempdir().unwrap();
    // 上级目录还不存在：Linux 上本机应用目录可能是第一次被用到。
    let base = tmp.path().join("local").join("sandbox-tmp");
    let home = private_home(&base);
    let temp = home.create_private(&base, Some(DISK_ROOT_MOUNTS)).unwrap();
    let path = temp.path().to_path_buf();
    assert_eq!(path.parent(), Some(base.canonicalize().unwrap().as_path()));
    assert!(is_call_dir_name(
        path.file_name().unwrap().to_str().unwrap()
    ));
    std::fs::create_dir(path.join("nested")).unwrap();
    std::fs::write(path.join("nested").join("file"), b"x").unwrap();
    let other = home.create_private(&base, None).unwrap();
    assert_ne!(other.path(), path);
    drop(temp);
    assert!(!path.exists());
    assert!(other.path().is_dir());
    drop(other);
    assert!(base.is_dir());
    assert_eq!(std::fs::read_dir(&base).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn private_dirs_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    std::fs::create_dir(&base).unwrap();
    std::fs::set_permissions(&base, std::fs::Permissions::from_mode(PERMISSION_BITS)).unwrap();
    let temp = private_home(&base).create_private(&base, None).unwrap();
    assert_eq!(mode_of(&base), PRIVATE_DIR_MODE);
    assert_eq!(mode_of(temp.path()), PRIVATE_DIR_MODE);
}

#[test]
fn a_file_in_place_of_the_base_is_an_error() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    std::fs::write(&base, b"not a directory").unwrap();
    let error = private_home(&base).create_private(&base, None).unwrap_err();
    assert_eq!(error.code(), SkillScriptError::Execution.code());
    assert!(base.is_file());
}

#[cfg(unix)]
#[test]
fn memory_filesystem_is_refused_with_its_own_code() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let home = private_home(&base);
    let error = home
        .create_private(&base, Some(MEMORY_ROOT_MOUNTS))
        .unwrap_err();
    assert!(matches!(error, SkillScriptError::SandboxTempOnMemoryFs));
    assert_eq!(std::fs::read_dir(&base).unwrap().count(), 0);
    // 换成磁盘文件系统、或者挂载表认不出来，都照常建。
    assert!(home.create_private(&base, Some(DISK_ROOT_MOUNTS)).is_ok());
    assert!(home.create_private(&base, Some("garbage")).is_ok());
}

/// 清理每个进程只做一次，做的时候把以前的进程留下的目录收走（清理本身的用例在 sweep/tests.rs）。
#[test]
fn first_call_sweeps_leftovers_once() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let leftover = base.join(LEFTOVER_NAME);
    std::fs::create_dir_all(&leftover).unwrap();
    let home = private_home(&base);
    assert!(!home.swept.is_completed());
    let _first = home.create_private(&base, None).unwrap();
    assert!(home.swept.is_completed());
    assert!(!leftover.exists());
    // 第二次调用不再清。
    std::fs::create_dir(&leftover).unwrap();
    let _second = home.create_private(&base, None).unwrap();
    assert!(leftover.is_dir());
}

/// 调用目录从建好到删掉一直锁着，别的进程的清理靠这个认出它在用。这里用同一个基目录上的第二个
/// `CallTempHome` 代替第二个进程（锁跟着打开的描述符走，同进程里也互相挡）；真起第二个进程的用例在
/// sweep/tests.rs。
#[cfg(unix)]
#[test]
fn private_call_dir_is_locked_while_alive() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let temp = private_home(&base).create_private(&base, None).unwrap();
    let path = temp.path().to_path_buf();
    assert!(DirLock::try_exclusive(&path).unwrap().is_none());

    let later_process = private_home(&base);
    let other = later_process.create_private(&base, None).unwrap();
    assert!(later_process.swept.is_completed());
    assert!(path.is_dir());
    assert_ne!(other.path(), path);

    drop(temp);
    assert!(!path.exists());
}

/// 调用目录锁不上、又不是文件系统加不了锁（加锁出错，或者别人正拿着）：这次调用不执行，刚建的目录
/// 不留下。各种加锁结果怎么算的用例在 in_use/tests.rs。
#[test]
fn a_call_dir_that_cannot_be_locked_is_removed_and_the_call_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let failed = Err(io::Error::other("lock failed"));
    let locks: [io::Result<Option<DirLock>>; 2] = [failed, Ok(None)];
    for lock in locks {
        let path = tmp.path().join(LEFTOVER_NAME);
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("file"), b"x").unwrap();
        assert!(locked_call_dir(path.clone(), lock).is_err());
        assert!(!path.exists());
    }
}

/// 文件系统加不了锁：目录照常交给调用方，用完照样删。
#[test]
fn a_call_dir_on_a_filesystem_without_locks_is_still_usable() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join(LEFTOVER_NAME);
    std::fs::create_dir(&path).unwrap();
    let unsupported = io::Error::from(io::ErrorKind::Unsupported);
    let temp = locked_call_dir(path.clone(), Err(unsupported)).unwrap();
    assert_eq!(temp.path(), path);
    assert!(path.is_dir());
    drop(temp);
    assert!(!path.exists());
}

/// 脚本把自己建的子目录改成属主也进不去，调用结束时照样删得掉。
/// 加回属主权限那一段只在 Linux 上有（见 owner_access.rs）。
#[cfg(target_os = "linux")]
#[test]
fn locked_down_subtree_is_still_removed() {
    use std::os::unix::fs::PermissionsExt;
    /// 谁都进不去、读不了、写不了。
    const NO_ACCESS_MODE: u32 = 0o000;
    let no_access = || std::fs::Permissions::from_mode(NO_ACCESS_MODE);
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let temp = private_home(&base).create_private(&base, None).unwrap();
    let path = temp.path().to_path_buf();
    let locked = path.join("locked");
    std::fs::create_dir_all(locked.join("inner")).unwrap();
    std::fs::write(locked.join("inner").join("file"), b"x").unwrap();
    std::fs::set_permissions(locked.join("inner"), no_access()).unwrap();
    std::fs::set_permissions(&locked, no_access()).unwrap();
    drop(temp);
    assert!(!path.exists());
}

#[test]
fn call_dir_names_have_the_expected_shape() {
    let name = dir_name(CALL_DIR_PREFIX);
    assert_eq!(name.len(), CALL_DIR_PREFIX.len() + CALL_DIR_RANDOM_LEN);
    assert!(is_call_dir_name(&name));
    assert_ne!(name, dir_name(CALL_DIR_PREFIX));
    for bad in WRONG_SHAPE_NAMES {
        assert!(!is_call_dir_name(bad), "{bad}");
    }
}
