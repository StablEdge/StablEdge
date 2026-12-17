//! `--mask` 给的目录本身的检查（要碰文件系统）。写法校验经 `parse_run` 测，在
//! run_args_mask_tests.rs。
//!
//! 前提：系统临时目录从 `/` 往下每一级都是真目录（不是符号链接）。不满足时第一条用例会
//! 明确失败，说明里带着是哪一级。

use super::*;

use std::os::unix::fs::symlink;
use std::sync::atomic::{AtomicU64, Ordering};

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

    /// 建一串子目录（可以多级）并返回路径。
    fn subdir(&self, name: &str) -> PathBuf {
        let dir = self.0.join(name);
        fs::create_dir_all(&dir).expect("创建子目录失败");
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
    // 不另开错误码：和别的参数错误一样。
    assert_eq!(err.code(), "SBX_ARGS_INVALID");
    assert_eq!(err.exit_code(), 125);
    err.message().to_string()
}

#[test]
fn real_directory_is_accepted() {
    let scratch = Scratch::new("mask-real");
    let dir = scratch.subdir("config/app");
    assert_eq!(check(&dir), Ok(()));
    // 里面有没有东西都一样：遮的就是有东西的目录。
    fs::write(dir.join("db"), b"x").expect("写测试文件");
    assert_eq!(check(&dir), Ok(()));
}

#[test]
fn missing_directory_is_rejected_and_not_created() {
    let scratch = Scratch::new("mask-missing");
    let missing = scratch.0.join("not-there");
    let message = rejected(&missing);
    assert!(message.contains("not-there"), "{message}");
    assert!(!missing.exists(), "检查不应把目录建出来");
}

#[test]
fn missing_parent_is_rejected_and_not_created() {
    let scratch = Scratch::new("mask-missing-parent");
    let parent = scratch.0.join("cache");
    let message = rejected(&parent.join("app"));
    // 报的是最上面那一级不存在的。
    let named = format!("（查到 {}）", parent.display());
    assert!(message.contains(&named), "{message}");
    assert!(!parent.exists(), "检查不应把上级目录建出来");
}

#[test]
fn file_is_rejected() {
    let scratch = Scratch::new("mask-file");
    let file = scratch.0.join("file");
    fs::write(&file, b"x").expect("写测试文件");
    let message = rejected(&file);
    assert!(message.contains("真目录"), "{message}");
}

#[test]
fn symlink_to_a_directory_is_rejected() {
    let scratch = Scratch::new("mask-link");
    let real = scratch.subdir("real");
    let link = scratch.0.join("link");
    symlink(&real, &link).expect("建符号链接");
    let message = rejected(&link);
    assert!(message.contains("符号链接"), "{message}");
}

#[test]
fn directory_below_a_symlinked_parent_is_rejected() {
    // 字面上的 link/app 存在、也是目录，但挂载会落到 real/app 上，link 这一级不是真目录。
    let scratch = Scratch::new("mask-link-parent");
    scratch.subdir("real/app");
    let link = scratch.0.join("link");
    symlink(scratch.0.join("real"), &link).expect("建符号链接");
    let through_link = link.join("app");
    assert!(through_link.is_dir(), "这条用例假定跟着链接走是个目录");

    let message = rejected(&through_link);
    assert!(message.contains("符号链接"), "{message}");
    // 说明里点的是出问题的那一级，不是最末一级。
    let named = format!("{}（", link.display());
    assert!(message.contains(&named), "{message}");
    // 不经过链接的那条路径照常通过。
    assert_eq!(check(&scratch.0.join("real/app")), Ok(()));
}
