use super::*;

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use super::super::in_use::DirLock;
use super::super::is_temp_dir_name;
use super::super::private_dir::PRIVATE_DIR_MODE;
use super::super::tests::DISK_ROOT_MOUNTS;

/// 一个形状对的解包目录名，当作以前的宿主进程留下的。
const UNPACK_LEFTOVER_NAME: &str = "run-0123456789ab";
/// 另一个形状对的名字：做成指到外面的符号链接，清理时不能跟进去。
const UNPACK_LINK_NAME: &str = "run-ba9876543210";
/// 不算解包目录的名字：随机部分短一位、长一位、含非十六进制字符、前缀不对。
const WRONG_SHAPE_NAMES: [&str; 4] = [
    "run-0123456789a",
    "run-0123456789abc",
    "run-0123456789ag",
    "runs-0123456789ab",
];
const PERMISSION_BITS: u32 = 0o777;
/// 只读不可写的目录权限：拿它造「基目录建不出来」。
const READ_ONLY_MODE: u32 = 0o500;
const BASE_NAME: &str = "unpack-tmp";

fn create(base: &Path) -> Result<UnpackTemp, UnpackTempUnavailable> {
    UnpackTemp::create_in(Some(base), Some(DISK_ROOT_MOUNTS), &Once::new())
}

fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & PERMISSION_BITS
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

fn names_in(dir: &Path) -> Vec<String> {
    let entries = std::fs::read_dir(dir).unwrap();
    let names = entries.map(|entry| entry.unwrap().file_name().into_string().unwrap());
    names.collect()
}

/// 建在基目录下（上级目录还不存在也行），名字 `run-` 开头，0700；用着的时候锁着；丢弃时连里面的
/// 东西一起删，基目录留着。
#[test]
fn unpack_temp_is_a_locked_private_dir_removed_on_drop() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("local").join(BASE_NAME);
    let temp = create(&base).expect("unpack temp");
    let path = temp.path().to_path_buf();
    assert_eq!(path.parent(), Some(base.canonicalize().unwrap().as_path()));
    let name = path.file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with(UNPACK_DIR_PREFIX), "{name}");
    assert!(is_temp_dir_name(name), "{name}");
    assert_eq!(mode_of(&path), PRIVATE_DIR_MODE);
    assert_eq!(mode_of(&base), PRIVATE_DIR_MODE);
    assert!(DirLock::try_exclusive(&path).unwrap().is_none());

    let other = create(&base).expect("unpack temp");
    assert_ne!(other.path(), path, "每次启动一个，不共用");
    std::fs::create_dir_all(path.join("_MEI123").join("lib")).unwrap();
    std::fs::write(path.join("_MEI123").join("lib").join("x.so"), b"x").unwrap();
    drop(temp);
    assert!(!path.exists());
    assert!(other.path().is_dir());
    drop(other);
    assert!(base.is_dir());
    assert!(names_in(&base).is_empty());
}

/// 取不到本机应用目录、基目录的位置上是个文件：不给目录，原因分得清，也不留下东西。
#[test]
fn no_unpack_temp_without_a_base() {
    let none = UnpackTemp::create_in(None, None, &Once::new()).unwrap_err();
    assert_eq!(none.reason, REASON_NO_BASE);

    let tmp = tempfile::tempdir().unwrap();
    let occupied = tmp.path().join(BASE_NAME);
    std::fs::write(&occupied, b"x").unwrap();
    assert_eq!(create(&occupied).unwrap_err().reason, REASON_SETUP);
    assert!(occupied.is_file());
}

/// 基目录建不出来（上级目录不可写）。root 不受权限位约束，造不出这种情形，跳过。
#[test]
fn no_unpack_temp_when_the_base_cannot_be_written() {
    let tmp = tempfile::tempdir().unwrap();
    let parent = tmp.path().join("read-only");
    std::fs::create_dir(&parent).unwrap();
    set_mode(&parent, READ_ONLY_MODE);
    let running_as_root = std::fs::write(parent.join("probe"), b"x").is_ok();
    let result = (!running_as_root).then(|| create(&parent.join(BASE_NAME)));
    // 先把权限改回来，断言失败时临时目录也删得掉。
    set_mode(&parent, PRIVATE_DIR_MODE);
    let Some(result) = result else {
        return;
    };
    assert_eq!(result.unwrap_err().reason, REASON_SETUP);
    assert!(names_in(&parent).is_empty());
}

/// 基目录所在的挂载带 `noexec`：不建子目录（解包出来的动态库在那上面加载不了）。
#[test]
fn no_unpack_temp_on_a_noexec_mount() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let base = root.join(BASE_NAME);
    let noexec = format!(
        "{DISK_ROOT_MOUNTS}\n2 1 8:2 / {} rw,nosuid,noexec - ext4 /dev/sda2 rw",
        root.display()
    );
    let error = UnpackTemp::create_in(Some(&base), Some(&noexec), &Once::new()).unwrap_err();
    assert_eq!(error.reason, REASON_NOEXEC);
    assert!(names_in(&base).is_empty());

    // 同一个挂载不带 `noexec` 时照常建。
    let exec = noexec.replace(",noexec", "");
    let temp = UnpackTemp::create_in(Some(&base), Some(&exec), &Once::new()).expect("unpack temp");
    assert!(temp.path().is_dir());
}

/// 启动时的清理：活着的（锁着的）留着，没人拿着的残留删掉；残留里指到外面的符号链接不跟，
/// 名字对的顶层符号链接也不跟；名字不对的不碰。同一个 `Once` 只清一次。
#[test]
fn sweep_keeps_live_dirs_removes_leftovers_and_follows_no_links() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join(BASE_NAME);
    let live = create(&base).expect("unpack temp");
    std::fs::write(live.path().join("file"), b"x").unwrap();

    let outside = tmp.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("keep"), b"x").unwrap();
    let leftover = base.join(UNPACK_LEFTOVER_NAME);
    std::fs::create_dir_all(leftover.join("_MEI1")).unwrap();
    std::os::unix::fs::symlink(&outside, leftover.join("_MEI1").join("link")).unwrap();
    let top_link = base.join(UNPACK_LINK_NAME);
    std::os::unix::fs::symlink(&outside, &top_link).unwrap();
    let wrong_shape: Vec<PathBuf> = WRONG_SHAPE_NAMES.map(|name| base.join(name)).to_vec();
    for dir in &wrong_shape {
        std::fs::create_dir(dir).unwrap();
    }

    let swept = Once::new();
    sweep_in(&base, &swept);
    assert!(swept.is_completed());
    assert!(!leftover.exists());
    assert!(live.path().join("file").is_file());
    assert!(outside.join("keep").is_file());
    assert!(top_link.symlink_metadata().is_ok());
    assert!(wrong_shape.iter().all(|dir| dir.is_dir()));

    std::fs::create_dir(&leftover).unwrap();
    sweep_in(&base, &swept);
    assert!(leftover.is_dir(), "每个进程只清一次");
}

/// 基目录还没有时清理不建它，`Once` 也不用掉，留给第一次建目录时清。
#[test]
fn sweep_without_a_base_creates_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join(BASE_NAME);
    let swept = Once::new();
    sweep_in(&base, &swept);
    assert!(!base.exists());
    assert!(!swept.is_completed());
}

#[test]
fn unpack_dir_names_have_their_own_shape() {
    assert!(is_temp_dir_name(UNPACK_LEFTOVER_NAME));
    for bad in WRONG_SHAPE_NAMES {
        assert!(!is_temp_dir_name(bad), "{bad}");
    }
}
