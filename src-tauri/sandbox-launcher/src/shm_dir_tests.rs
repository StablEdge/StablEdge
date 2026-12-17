use super::*;

use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

const STAT: &str = "/usr/bin/stat";
const HOST_SHM: &str = "/dev/shm";

static SEQ: AtomicU64 = AtomicU64::new(0);

/// 测试专用的唯一目录，结束时删除。
struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::SeqCst);
        let name = format!("stabledge-sbx-ut-{tag}-{}-{seq}", std::process::id());
        let path = std::env::temp_dir().join(name);
        // 用 create_dir 而不是 create_dir_all：目录已存在就失败，保证唯一。
        fs::create_dir(&path).expect("创建测试目录失败");
        Scratch(path)
    }

    fn subdir(&self, name: &str) -> PathBuf {
        let dir = self.0.join(name);
        fs::create_dir(&dir).expect("创建子目录失败");
        dir
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn rejected(dir: &Path) -> String {
    let err = check(dir).expect_err("应被拒绝");
    assert_eq!(err.code(), "SBX_SHM_DIR_INVALID");
    err.message().to_string()
}

/// 用 coreutils 的 `stat -f` 另问一遍文件系统类型，不经过被测代码里的那张表。
fn stat_says_memory(dir: &Path) -> bool {
    let out = Command::new(STAT)
        .args(["-f", "-c", "%T"])
        .arg(dir)
        .output()
        .expect("执行 stat 失败");
    assert!(out.status.success(), "stat -f 应成功");
    let name = String::from_utf8_lossy(&out.stdout);
    matches!(name.trim(), "tmpfs" | "ramfs" | "hugetlbfs")
}

#[test]
fn memory_filesystems_are_recognised_by_magic() {
    assert_eq!(memory_filesystem(0x0102_1994), Some("tmpfs"));
    assert_eq!(memory_filesystem(0x8584_58f6), Some("ramfs"));
    assert_eq!(memory_filesystem(0x9584_58f6), Some("hugetlbfs"));
    // ext4、btrfs、xfs、overlayfs、NFS，以及不存在的 0。
    for disk in [0xef53, 0x9123_683e, 0x5846_5342, 0x794c_7630, 0x6969, 0] {
        assert_eq!(memory_filesystem(disk), None, "{disk:#x}");
    }
}

#[test]
fn missing_path_is_rejected() {
    let scratch = Scratch::new("shm-missing");
    let message = rejected(&scratch.0.join("nope"));
    assert!(message.contains("nope"), "{message}");
}

#[test]
fn file_is_rejected() {
    let scratch = Scratch::new("shm-file");
    let file = scratch.0.join("file");
    fs::write(&file, b"x").expect("写测试文件");
    let message = rejected(&file);
    assert!(message.contains("必须是目录"), "{message}");
}

#[test]
fn symlink_to_a_directory_is_rejected() {
    let scratch = Scratch::new("shm-link");
    let real = scratch.subdir("real");
    let link = scratch.0.join("link");
    std::os::unix::fs::symlink(&real, &link).expect("建符号链接");
    let message = rejected(&link);
    assert!(message.contains("符号链接"), "{message}");
}

#[test]
fn host_shm_is_rejected_as_a_memory_filesystem() {
    // 只读宿主的 /dev/shm，不往里写。它里面有没有东西都一样：文件系统这一项先查。
    assert!(
        stat_says_memory(Path::new(HOST_SHM)),
        "这条用例假定宿主的 {HOST_SHM} 是内存文件系统"
    );
    let message = rejected(Path::new(HOST_SHM));
    assert!(message.contains("tmpfs"), "{message}");
}

#[test]
fn empty_directory_is_accepted_only_on_disk() {
    let scratch = Scratch::new("shm-empty");
    let dir = scratch.subdir("shm");
    let on_memory = stat_says_memory(&dir);
    let result = check(&dir);
    // 临时目录在磁盘上（Ubuntu、Debian 12）时应通过；在 tmpfs 上（有的发行版的 /tmp）时应被拒。
    assert_eq!(
        result.is_err(),
        on_memory,
        "检查结果应和 stat -f 说的一致：{result:?}"
    );
}

#[test]
fn directory_with_content_is_rejected() {
    let scratch = Scratch::new("shm-used");
    let dir = scratch.subdir("shm");
    if stat_says_memory(&dir) {
        // 临时目录在内存文件系统上时轮不到「是不是空的」这一项，上一条用例已经覆盖。
        return;
    }
    fs::write(dir.join("sem.leftover"), b"x").expect("写测试文件");
    let message = rejected(&dir);
    assert!(message.contains("sem.leftover"), "{message}");
}
