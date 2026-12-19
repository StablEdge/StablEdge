use super::*;

use super::super::in_use::DirLock;
use super::super::private_dir::PRIVATE_DIR_MODE;
use super::super::sweep::{remove_unused, Swept};
use super::super::tests::{private_home, DISK_ROOT_MOUNTS, LEFTOVER_NAME};
use super::super::{is_call_dir_name, is_temp_dir_name};

/// 一个形状对的 Worker 临时目录名，当作以前的进程留下的。
const WORKER_LEFTOVER_NAME: &str = "worker-0123456789ab";
/// 不算 Worker 临时目录的名字：随机部分短一位、长一位、含非十六进制字符、前缀不对。
const WRONG_SHAPE_NAMES: [&str; 4] = [
    "worker-0123456789a",
    "worker-0123456789abc",
    "worker-0123456789ag",
    "workers-0123456789ab",
];
const MEMORY_ROOT_MOUNTS: &str = "1 0 0:1 / / rw - tmpfs tmpfs rw";
const PERMISSION_BITS: u32 = 0o777;

fn create(base: &Path) -> WorkerTemp {
    WorkerTemp::create_in(Some(base), None, &Once::new()).expect("worker temp")
}

fn name_of(path: &Path) -> &str {
    path.file_name().unwrap().to_str().unwrap()
}

/// 建在基目录下，名字是 `worker-` 开头的那一种（不会被当成调用目录），0700；丢弃时连里面的东西一起删。
#[test]
fn worker_temp_is_a_private_dir_under_the_base_and_is_removed_on_drop() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    // 上级目录还不存在：本机应用目录可能是第一次被用到。
    let base = tmp.path().join("local").join("sandbox-tmp");
    let mounts = Some(DISK_ROOT_MOUNTS);
    let temp = WorkerTemp::create_in(Some(&base), mounts, &Once::new()).expect("worker temp");
    let path = temp.path().to_path_buf();
    assert_eq!(path.parent(), Some(base.canonicalize().unwrap().as_path()));
    assert_eq!(temp.base(), base.canonicalize().unwrap());
    let name = name_of(&path);
    assert!(name.starts_with(WORKER_DIR_PREFIX), "{name}");
    assert!(is_temp_dir_name(name) && !is_call_dir_name(name), "{name}");
    let mode = std::fs::metadata(&path).unwrap().permissions().mode() & PERMISSION_BITS;
    assert_eq!(mode, PRIVATE_DIR_MODE);

    let other = create(&base);
    assert_ne!(other.path(), path, "每个 Worker 一个，不共用");
    std::fs::create_dir(path.join("nested")).unwrap();
    std::fs::write(path.join("nested").join("file"), b"x").unwrap();
    drop(temp);
    assert!(!path.exists());
    assert!(other.path().is_dir());
}

/// 取不到本机应用目录、基目录在内存文件系统上、目录建不出来：都不给目录，也不留下东西。
#[test]
fn no_worker_temp_without_a_usable_base() {
    assert!(WorkerTemp::create_in(None, None, &Once::new()).is_err());

    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let on_memory_fs = Some(MEMORY_ROOT_MOUNTS);
    assert!(WorkerTemp::create_in(Some(&base), on_memory_fs, &Once::new()).is_err());
    assert_eq!(std::fs::read_dir(&base).unwrap().count(), 0);

    // 基目录的位置上是个文件。
    let occupied = tmp.path().join("occupied");
    std::fs::write(&occupied, b"x").unwrap();
    assert!(WorkerTemp::create_in(Some(&occupied), None, &Once::new()).is_err());
    assert!(occupied.is_file());
}

/// Worker 活着的时候目录一直锁着，清残留的一方（别的进程，或本进程的脚本调用那一路）不删它；
/// 以前的进程留下的同类目录、调用目录照常被收走；名字不对的不碰。
#[test]
fn a_live_worker_temp_survives_the_sweep_and_leftovers_do_not() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let temp = create(&base);
    let path = temp.path().to_path_buf();
    std::fs::write(path.join("file"), b"x").unwrap();
    assert!(DirLock::try_exclusive(&path).unwrap().is_none());

    let leftovers = [WORKER_LEFTOVER_NAME, LEFTOVER_NAME].map(|name| base.join(name));
    let wrong_shape = WRONG_SHAPE_NAMES.map(|name| base.join(name));
    for dir in leftovers.iter().chain(&wrong_shape) {
        std::fs::create_dir(dir).unwrap();
    }
    let swept = remove_unused(&base);
    let expected = Swept {
        removed: leftovers.len(),
        in_use: 1,
        ..Swept::default()
    };
    assert_eq!(swept, expected);
    assert!(path.join("file").is_file());
    assert!(leftovers.iter().all(|dir| !dir.exists()));
    assert!(wrong_shape.iter().all(|dir| dir.is_dir()));

    // 脚本调用那一路在同一个基目录上首次建目录时也会清一次：同样不动活着的 Worker 的目录。
    let home = private_home(&base);
    let _call = home.create_private(&base, None).unwrap();
    assert!(path.join("file").is_file());

    drop(temp);
    assert!(!path.exists());
}

/// 第一次建的时候顺带清一次残留，之后不再清（清的时候别的进程建不了目录，见 sweep.rs）。
#[test]
fn the_first_worker_temp_sweeps_leftovers_once() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    let leftover = base.join(WORKER_LEFTOVER_NAME);
    std::fs::create_dir_all(&leftover).unwrap();
    let swept = Once::new();
    let _first = WorkerTemp::create_in(Some(&base), None, &swept).expect("worker temp");
    assert!(swept.is_completed());
    assert!(!leftover.exists());

    std::fs::create_dir(&leftover).unwrap();
    let _second = WorkerTemp::create_in(Some(&base), None, &swept).expect("worker temp");
    assert!(leftover.is_dir());
}

/// 测试用的那个入口：自带基目录，丢弃时目录和基目录都不留。
#[test]
fn a_worker_temp_in_its_own_base_leaves_nothing_behind() {
    let temp = WorkerTemp::in_own_base().expect("worker temp");
    let path = temp.path().to_path_buf();
    let base = temp.base().to_path_buf();
    assert!(path.is_dir());
    drop(temp);
    assert!(!path.exists());
    assert!(!base.exists());
}

#[test]
fn worker_dir_names_have_their_own_shape() {
    assert!(is_temp_dir_name(WORKER_LEFTOVER_NAME));
    assert!(!is_call_dir_name(WORKER_LEFTOVER_NAME));
    assert!(is_temp_dir_name(LEFTOVER_NAME));
    for bad in WRONG_SHAPE_NAMES {
        assert!(!is_temp_dir_name(bad), "{bad}");
    }
}
