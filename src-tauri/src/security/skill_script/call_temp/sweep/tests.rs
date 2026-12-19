use super::*;

use super::super::tests::{LEFTOVER_NAME, WRONG_SHAPE_NAMES};

#[cfg(unix)]
use super::super::{CallTempHome, Place};

#[cfg(unix)]
use std::path::PathBuf;
#[cfg(unix)]
use std::time::{Duration, Instant};

/// 第二个进程用的环境变量：基目录，和「调用目录已经建好锁上」时要建的标记文件。只有两个都给了，
/// `holder_process` 才干活。
#[cfg(unix)]
const HOLDER_BASE_ENV: &str = "STABLEDGE_TEST_SANDBOX_TMP_HOLDER_BASE";
#[cfg(unix)]
const HOLDER_READY_ENV: &str = "STABLEDGE_TEST_SANDBOX_TMP_HOLDER_READY";
/// 第二个进程最多活这么久：父进程没来得及杀它（父进程自己被杀）时不留孤儿。
#[cfg(unix)]
const HOLDER_MAX_LIFE: Duration = Duration::from_secs(120);
/// 等第二个进程起来并建好目录的上限；机器忙的时候测试程序自己起得慢。
#[cfg(unix)]
const HOLDER_START_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(unix)]
const POLL_INTERVAL: Duration = Duration::from_millis(20);
/// 「清理的一方应该还在等锁」这件事观察多久。
#[cfg(unix)]
const BLOCKED_OBSERVATION: Duration = Duration::from_millis(300);
/// 本测试放掉锁以后，最多等这么久让锁真的放掉（为什么要等见 `keeps_a_locked_dir_however_old_it_looks`）。
#[cfg(unix)]
const RELEASE_TIMEOUT: Duration = Duration::from_secs(5);

fn only(removed: usize) -> Swept {
    Swept {
        removed,
        ..Swept::default()
    }
}

/// 一轮清理只看到一个目录、它有人在用。
#[cfg(unix)]
fn one_in_use() -> Swept {
    Swept {
        in_use: 1,
        ..Swept::default()
    }
}

/// 没人拿着的调用目录不管多新都删；名字不对的目录、名字对但不是目录的，都不碰。
///
/// 清残留删目录用的是 `remove_tree`，和调用结束时删自己的目录是同一个函数：按描述符走、不跟符号
/// 链接，子树权限被改坏了也删得掉。这些情形在 `call_temp/tests.rs` 的
/// `locked_down_subtree_is_still_removed` 和 owner_access_tests.rs 里测，这里不重复。
#[test]
fn removes_unlocked_call_dirs_and_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path();
    let leftover = base.join(LEFTOVER_NAME);
    std::fs::create_dir_all(leftover.join("nested")).unwrap();
    std::fs::write(leftover.join("nested").join("file"), b"x").unwrap();
    let wrong_shape = WRONG_SHAPE_NAMES.map(|name| base.join(name));
    for dir in &wrong_shape {
        std::fs::create_dir(dir).unwrap();
    }
    let file_with_the_name = base.join("call-0123456789ac");
    std::fs::write(&file_with_the_name, b"x").unwrap();

    assert_eq!(remove_unused(base), only(1));
    assert!(!leftover.exists());
    for dir in &wrong_shape {
        assert!(dir.is_dir(), "{}", dir.display());
    }
    assert!(file_with_the_name.is_file());
    assert_eq!(remove_unused(base), Swept::default());
}

/// 名字符合形状的符号链接不跟：链接和它指向的目录都留着。
#[cfg(unix)]
#[test]
fn does_not_follow_symlinks() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("base");
    let outside = tmp.path().join("outside");
    std::fs::create_dir(&base).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("keep"), b"x").unwrap();
    let link = base.join(LEFTOVER_NAME);
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    assert_eq!(remove_unused(&base), Swept::default());
    assert!(link.symlink_metadata().is_ok());
    assert!(outside.join("keep").is_file());
}

/// 有人拿着锁的目录不删，哪怕它的修改时间看上去很旧（休眠醒来、改过系统时间都会这样）；
/// 锁放掉以后就能删。
///
/// 后一半要等：锁挂在打开的文件上，不在描述符上。同一个测试程序里别的用例正好在起子进程时，子进程
/// 换成新程序之前手里有这个描述符的副本，锁要等那份副本也关了才放（in_use.rs 的说明里有）。所以
/// `drop` 完马上清，可能仍看到「有人在用」——清理的一方这时跳过是对的。这里在 `RELEASE_TIMEOUT` 内
/// 重试，只在结果正好是「一个有人在用」时重试，别的结果当场算失败。11-24 在 staging 的 tv5 轮碰上过
/// 一次（当时容器读盘被限速、内存顶着上限；是不是因此拉长，没证实；那次整组只跑了 0.31 秒，空当
/// 不会比这更长）。前一半「锁着就不删」不等、不重试。
#[cfg(unix)]
#[test]
fn keeps_a_locked_dir_however_old_it_looks() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path();
    let dir = base.join(LEFTOVER_NAME);
    std::fs::create_dir(&dir).unwrap();
    std::fs::File::open(&dir)
        .unwrap()
        .set_modified(std::time::SystemTime::UNIX_EPOCH)
        .unwrap();
    let in_use = DirLock::try_exclusive(&dir).unwrap().unwrap();

    let swept = remove_unused(base);
    assert_eq!(
        swept,
        Swept {
            in_use: 1,
            ..Swept::default()
        }
    );
    assert!(dir.is_dir());

    drop(in_use);
    let released = Instant::now();
    let mut swept = remove_unused(base);
    while swept == one_in_use() && released.elapsed() < RELEASE_TIMEOUT {
        std::thread::sleep(POLL_INTERVAL);
        swept = remove_unused(base);
    }
    assert_eq!(swept, only(1));
    assert!(!dir.exists());
}

/// 有进程正在建调用目录（拿着基目录的共享锁）时，清理等它建完锁好再开始挑。
#[cfg(unix)]
#[test]
fn waits_while_a_call_dir_is_being_created() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().to_path_buf();
    let leftover = base.join(LEFTOVER_NAME);
    std::fs::create_dir(&leftover).unwrap();
    let creating = DirLock::shared(&base).unwrap();

    let sweeper = std::thread::spawn({
        let base = base.clone();
        move || remove_unused(&base)
    });
    std::thread::sleep(BLOCKED_OBSERVATION);
    assert!(!sweeper.is_finished());
    assert!(leftover.is_dir());

    drop(creating);
    assert_eq!(sweeper.join().unwrap(), only(1));
    assert!(!leftover.exists());
}

/// 第二个进程的那一半：平常跑测试时两个环境变量都没有，什么都不做。由下面的用例把本测试程序
/// 重新起一遍、只跑这一个用例时，在给定的基目录里建一个调用目录，一直拿着，等父进程来杀。
#[cfg(unix)]
#[test]
fn holder_process() {
    let (Some(base), Some(ready)) = (
        std::env::var_os(HOLDER_BASE_ENV),
        std::env::var_os(HOLDER_READY_ENV),
    ) else {
        return;
    };
    let base = PathBuf::from(base);
    let home = CallTempHome::at(Place::Private(Some(base.clone())));
    let _held = home.create_private(&base, None).unwrap();
    std::fs::write(ready, b"").unwrap();
    std::thread::sleep(HOLDER_MAX_LIFE);
}

/// 被测试提前结束（断言失败）时也把第二个进程收掉。
#[cfg(unix)]
struct Holder(std::process::Child);

#[cfg(unix)]
impl Holder {
    /// 强杀：和宿主被强杀时一样，来不及删自己的调用目录。
    fn kill(&mut self) {
        // 已经退出时 kill 出错，不用管。
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(unix)]
impl Drop for Holder {
    fn drop(&mut self) {
        self.kill();
    }
}

/// 真起第二个进程：它正在用的调用目录，本进程清不掉；它被强杀以后，同一个目录成了残留，清得掉。
#[cfg(unix)]
#[test]
fn a_dir_held_by_another_process_goes_only_after_that_process_dies() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("sandbox-tmp");
    std::fs::create_dir(&base).unwrap();
    let ready = tmp.path().join("ready");
    // 测试程序认的用例名不带 crate 名。
    let (_crate_name, this_module) = module_path!().split_once("::").unwrap();
    let holder_test = format!("{this_module}::holder_process");
    let mut holder = Holder(
        std::process::Command::new(std::env::current_exe().unwrap())
            .args([holder_test.as_str(), "--exact"])
            .env(HOLDER_BASE_ENV, &base)
            .env(HOLDER_READY_ENV, &ready)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap(),
    );
    let started = Instant::now();
    while !ready.exists() {
        assert!(
            holder.0.try_wait().unwrap().is_none(),
            "the holder process exited before creating its directory"
        );
        assert!(
            started.elapsed() < HOLDER_START_TIMEOUT,
            "the holder process did not get ready in time"
        );
        std::thread::sleep(POLL_INTERVAL);
    }
    let entries: Vec<PathBuf> = std::fs::read_dir(&base)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    let [held] = entries.as_slice() else {
        panic!("expected exactly one call directory, found {entries:?}");
    };

    let swept = remove_unused(&base);
    assert_eq!(
        swept,
        Swept {
            in_use: 1,
            ..Swept::default()
        }
    );
    assert!(held.is_dir());

    holder.kill();
    assert!(
        held.is_dir(),
        "a killed process leaves its directory behind"
    );
    assert_eq!(remove_unused(&base), only(1));
    assert!(!held.exists());
}
