//! 管理员目录和调用方文件的核对。全在临时目录里做，「管理员」和「发起人」都是跑测试的用户。
//! 拷进管理员目录的用例在 staging_copy_tests.rs，用这里的辅助函数。
//!
//! 换文件访问的身份在这里是假的（只记不换），测的是「什么时候换、换成谁、没换成怎么办」；真换
//! 以后内核怎么判权限在 sys_identity_tests.rs。

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;

use super::*;
use crate::identity::effective_uid;
use crate::test_support::{layout_under, FakeSystem, TempDir};

/// 权限里只看这九位。
const PERMISSION_BITS: u32 = 0o777;
const GROUP_WRITABLE_MODE: u32 = 0o770;
const WORLD_READABLE_MODE: u32 = 0o755;
const FIFO_MODE: u32 = 0o600;
/// 测试里用的假上限。
const SMALL_LIMIT: u64 = 16;
pub(super) const CONTENT: &[u8] = b"0123456789";
/// 打开一次要换两回身份：这是它们的序号。
const SWITCH_TO_CALLER: usize = 0;
const SWITCH_BACK: usize = 1;

pub(super) fn me() -> Caller {
    Caller {
        uid: effective_uid(),
    }
}

fn someone_else() -> Caller {
    Caller {
        uid: effective_uid().wrapping_add(1),
    }
}

pub(super) fn mode_of(path: &Path) -> u32 {
    let meta = std::fs::symlink_metadata(path).expect("查不了");
    meta.permissions().mode() & PERMISSION_BITS
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("改不了权限");
}

pub(super) fn write_file(dir: &TempDir, name: &str, content: &[u8]) -> PathBuf {
    let path = dir.path().join(name);
    std::fs::write(&path, content).expect("建不了文件");
    path
}

pub(super) fn assert_outcome<T: std::fmt::Debug>(result: Result<T, Failure>, expected: Outcome) {
    let failure = result.expect_err("应当被拒绝");
    assert_eq!(failure.outcome, expected, "{}", failure.reason);
}

/// 用假的系统接口打开：测的是打开以后在描述符上的核对。布局里只用到「管理员是谁」。
pub(super) fn open(path: &Path, caller: Caller, max_bytes: u64) -> Result<(File, u64), Failure> {
    open_callers_file(
        &FakeSystem::new(),
        &layout_under(path),
        path,
        caller,
        max_bytes,
    )
}

/// 以自己为发起人打开，连同「身份先后被换成了谁」一起返回。「管理员」用另一个人，好和发起人分开。
/// `fails_at` 是第几次换身份会失败。
fn open_watching_identity(
    path: &Path,
    fails_at: Option<usize>,
) -> (Result<(File, u64), Failure>, Vec<u32>) {
    let mut layout = layout_under(path);
    layout.admin_uid = someone_else().uid;
    let system = FakeSystem::new();
    system.file_identity_fails_at.set(fails_at);
    let result = open_callers_file(&system, &layout, path, me(), SMALL_LIMIT);
    let seen = system.file_identities.borrow().clone();
    (result, seen)
}

// ---- 第 3 步 ----

#[test]
fn admin_dirs_are_created_owner_only_when_missing() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    prepare_admin_dirs(&layout).expect("应当建得出");
    assert_eq!(mode_of(&layout.admin_cache_dir), DIR_MODE);
    assert_eq!(mode_of(&layout.admin_update_dir), DIR_MODE);
    // 再跑一次：已经存在、合规，照样通过。
    prepare_admin_dirs(&layout).expect("已存在且合规应当通过");
}

#[test]
fn existing_admin_dir_that_others_cannot_write_is_accepted_as_is() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    std::fs::create_dir(&layout.admin_cache_dir).expect("建不了目录");
    set_mode(&layout.admin_cache_dir, WORLD_READABLE_MODE);
    prepare_admin_dirs(&layout).expect("别人不可写就算合规");
    // 不去改它。
    assert_eq!(mode_of(&layout.admin_cache_dir), WORLD_READABLE_MODE);
}

#[test]
fn group_writable_admin_dir_is_rejected_and_left_alone() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    std::fs::create_dir(&layout.admin_cache_dir).expect("建不了目录");
    set_mode(&layout.admin_cache_dir, GROUP_WRITABLE_MODE);
    assert_outcome(prepare_admin_dirs(&layout), Outcome::BadSystemState);
    assert_eq!(mode_of(&layout.admin_cache_dir), GROUP_WRITABLE_MODE);
    assert!(!layout.admin_update_dir.exists());
}

#[test]
fn admin_dir_owned_by_someone_else_is_rejected() {
    let root = TempDir::new();
    let mut layout = layout_under(root.path());
    layout.admin_uid = effective_uid().wrapping_add(1);
    assert_outcome(prepare_admin_dirs(&layout), Outcome::BadSystemState);
}

#[test]
fn admin_dir_that_is_a_symlink_or_a_file_is_rejected() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    let real = root.path().join("elsewhere");
    std::fs::create_dir(&real).expect("建不了目录");
    std::os::unix::fs::symlink(&real, &layout.admin_cache_dir).expect("建不了符号链接");
    assert_outcome(prepare_admin_dirs(&layout), Outcome::BadSystemState);

    let other_root = TempDir::new();
    let other = layout_under(other_root.path());
    std::fs::write(&other.admin_cache_dir, b"").expect("建不了文件");
    assert_outcome(prepare_admin_dirs(&other), Outcome::BadSystemState);
}

#[test]
fn leftovers_from_a_previous_run_are_removed() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    prepare_admin_dirs(&layout).expect("应当建得出");
    let stale_dir = layout.admin_update_dir.join("stage-old");
    std::fs::create_dir(&stale_dir).expect("建不了目录");
    std::fs::write(stale_dir.join("package.deb"), CONTENT).expect("建不了文件");
    std::fs::write(layout.admin_update_dir.join("stray-file"), CONTENT).expect("建不了文件");
    // 指到外面的符号链接：只删链接本身，不跟过去。
    let outside = write_file(&root, "outside", CONTENT);
    std::os::unix::fs::symlink(&outside, layout.admin_update_dir.join("stray-link"))
        .expect("建不了符号链接");

    prepare_admin_dirs(&layout).expect("应当清得掉");
    let left = std::fs::read_dir(&layout.admin_update_dir)
        .expect("读不了目录")
        .count();
    assert_eq!(left, 0);
    assert_eq!(
        std::fs::read(&outside).expect("外面的文件应当还在"),
        CONTENT
    );
}

// ---- 第 4 步：打开并核对 ----

#[test]
fn callers_own_regular_file_is_accepted_with_its_size() {
    let dir = TempDir::new();
    let path = write_file(&dir, "update.deb", CONTENT);
    let (_file, size) = open(&path, me(), SMALL_LIMIT).expect("应当通过");
    assert_eq!(size, CONTENT.len() as u64);
}

#[test]
fn file_is_opened_as_the_caller_and_the_admin_identity_is_put_back() {
    let dir = TempDir::new();
    let path = write_file(&dir, "update.deb", CONTENT);
    let (result, seen) = open_watching_identity(&path, None);
    result.expect("应当通过");
    // 正好两次：先换成发起人，再换回管理员。
    assert_eq!(seen, vec![me().uid, someone_else().uid]);
}

#[test]
fn admin_identity_is_put_back_even_when_the_file_cannot_be_opened() {
    let dir = TempDir::new();
    let (result, seen) = open_watching_identity(&dir.path().join("missing"), None);
    assert_outcome(result, Outcome::BadRequest);
    assert_eq!(seen, vec![me().uid, someone_else().uid]);
}

#[test]
fn nothing_is_opened_when_the_callers_identity_cannot_be_taken() {
    let dir = TempDir::new();
    let path = write_file(&dir, "update.deb", CONTENT);
    let (result, seen) = open_watching_identity(&path, Some(SWITCH_TO_CALLER));
    // 文件本身没有问题，照样拒绝，而且是「系统状态不对」，不是「请求不对」。
    assert_outcome(result, Outcome::BadSystemState);
    // 没换成就停在那里，没有第二次。
    assert_eq!(seen, vec![me().uid]);
}

#[test]
fn a_good_file_is_still_refused_when_the_admin_identity_cannot_be_put_back() {
    let dir = TempDir::new();
    let path = write_file(&dir, "update.deb", CONTENT);
    let (result, seen) = open_watching_identity(&path, Some(SWITCH_BACK));
    assert_outcome(result, Outcome::BadSystemState);
    assert_eq!(seen, vec![me().uid, someone_else().uid]);
}

#[test]
fn missing_file_is_rejected() {
    let dir = TempDir::new();
    let result = open(&dir.path().join("missing"), me(), SMALL_LIMIT);
    assert_outcome(result, Outcome::BadRequest);
}

#[test]
fn symlink_is_rejected_even_when_it_points_at_a_good_file() {
    let dir = TempDir::new();
    let real = write_file(&dir, "real.deb", CONTENT);
    let link = dir.path().join("link.deb");
    std::os::unix::fs::symlink(&real, &link).expect("建不了符号链接");
    assert_outcome(open(&link, me(), SMALL_LIMIT), Outcome::BadRequest);
}

#[test]
fn directory_is_rejected() {
    let dir = TempDir::new();
    assert_outcome(open(dir.path(), me(), SMALL_LIMIT), Outcome::BadRequest);
}

#[test]
fn named_pipe_is_rejected_without_blocking() {
    let dir = TempDir::new();
    let path = dir.path().join("pipe");
    let c_path = CString::new(path.as_os_str().as_bytes()).expect("路径里不应有 NUL");
    // SAFETY: `c_path` 是以 NUL 结尾的有效字符串。
    let rc = unsafe { libc::mkfifo(c_path.as_ptr(), FIFO_MODE) };
    assert_eq!(rc, 0, "建不了管道");
    // 没有写的一方。阻塞方式打开会一直卡住；这里应当马上返回并拒绝。
    assert_outcome(open(&path, me(), SMALL_LIMIT), Outcome::BadRequest);
}

#[test]
fn file_owned_by_someone_else_is_rejected() {
    let dir = TempDir::new();
    let path = write_file(&dir, "update.deb", CONTENT);
    let result = open(&path, someone_else(), SMALL_LIMIT);
    assert_outcome(result, Outcome::BadRequest);
}

#[test]
fn empty_file_is_rejected() {
    let dir = TempDir::new();
    let path = write_file(&dir, "update.deb", b"");
    assert_outcome(open(&path, me(), SMALL_LIMIT), Outcome::BadRequest);
}

#[test]
fn file_over_the_limit_is_rejected_and_one_at_the_limit_is_not() {
    let dir = TempDir::new();
    let at_limit = write_file(&dir, "at-limit", &[0u8; SMALL_LIMIT as usize]);
    open(&at_limit, me(), SMALL_LIMIT).expect("正好等于上限应当通过");
    let over = write_file(&dir, "over", &[0u8; SMALL_LIMIT as usize + 1]);
    assert_outcome(open(&over, me(), SMALL_LIMIT), Outcome::BadRequest);
}
