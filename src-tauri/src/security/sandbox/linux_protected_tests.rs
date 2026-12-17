//! 名单怎么拼；真的文件系统上怎么算、怎么先建目录；接进一次调用以后假启动器收到什么。

use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

use tempfile::TempDir;

use super::super::linux::{execute_guarded, no_groups};
use super::super::linux_args::OPT_MASK;
use super::super::linux_mask::Refusal;
use super::super::linux_mask_links::LinkAt;
use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{CallFixture, FakeLauncher, PROBE_USABLE};
use super::super::SandboxError;
use super::{
    all_or_none, link_at_on_disk, plan_on_disk, protected_dirs, MaskFailure, CREATED_DIR_MODE,
    LOG_CREATE_FAILED,
};
use crate::ai_runtime::install::short_uv_cache_dir;
use crate::storage::data_root::DataRoot;

const RUN_OK: &str = "exit 0";
const MODE_BITS: u32 = 0o777;
/// 属主能进、不能往里建东西。
const NO_WRITE_DIR_MODE: u32 = 0o500;

/// 一棵真的目录树：`home` 当工作区，里面有应用的配置目录 `home/.config/app`。
struct Tree {
    /// 只为持有目录：随这个值一起删。
    _tmp: TempDir,
    base: PathBuf,
}

impl Tree {
    fn new() -> Self {
        let tmp = tempfile::tempdir().expect("tempdir");
        let base = tmp.path().canonicalize().expect("真实路径");
        fs::create_dir_all(base.join("home/.config/app")).expect("建目录");
        Self { _tmp: tmp, base }
    }

    fn at(&self, relative: &str) -> PathBuf {
        self.base.join(relative)
    }
}

#[test]
fn framework_dirs_count_only_when_every_one_is_known() {
    let known = |path: &str| Ok::<PathBuf, ()>(PathBuf::from(path));
    let both = all_or_none([known("/a"), known("/b")]);
    assert_eq!(both, Some(vec![PathBuf::from("/a"), PathBuf::from("/b")]));
    assert_eq!(all_or_none([known("/a"), Err(())]), None);
}

#[test]
fn list_holds_the_data_root_the_local_app_dir_and_the_framework_dirs() {
    let data_root = DataRoot::e2e(Path::new("/e2e"));
    let framework = [PathBuf::from("/home/u/.cache/com.example.app")];
    let dirs = protected_dirs(&data_root, &framework);

    let local_app_dir = data_root.local_app_dir().expect("本机应用目录");
    let sandbox_tmp = data_root.sandbox_tmp_base().expect("临时目录基目录");
    // 装包用的下载缓存：算法用的就是装包那边的同一个函数。
    let uv_cache = short_uv_cache_dir(&data_root.config_dir);
    let wanted = [
        &data_root.config_dir,
        &local_app_dir,
        &sandbox_tmp,
        &framework[0],
        &uv_cache,
    ];
    for dir in wanted {
        assert!(dirs.contains(dir), "{}", dir.display());
    }
}

#[test]
fn link_at_on_disk_tells_links_plain_entries_and_gaps_apart() {
    let tree = Tree::new();
    fs::write(tree.at("home/file"), b"x").expect("写文件");
    symlink("../elsewhere/x", tree.at("home/dangling")).expect("建链接");

    // 报的是链接里写的文字本身，不解开、不管它指的东西在不在。
    let dangling = link_at_on_disk(&tree.at("home/dangling"));
    assert_eq!(dangling, LinkAt::Link(PathBuf::from("../elsewhere/x")));
    assert_eq!(link_at_on_disk(&tree.at("home/.config")), LinkAt::NotLink);
    assert_eq!(link_at_on_disk(&tree.at("home/file")), LinkAt::NotLink);
    assert_eq!(link_at_on_disk(&tree.at("home/none")), LinkAt::Missing);
    assert_eq!(link_at_on_disk(&tree.at("home/none/x")), LinkAt::Missing);
    let below_a_file = link_at_on_disk(&tree.at("home/file/x"));
    assert_eq!(below_a_file, LinkAt::Unreadable);
}

#[test]
fn existing_directory_inside_the_workspace_is_masked() {
    let tree = Tree::new();
    let app = tree.at("home/.config/app");
    let masks = plan_on_disk(std::slice::from_ref(&app), &[tree.at("home")]);
    assert_eq!(masks, Ok(vec![app]));
}

#[test]
fn missing_directory_is_created_private_and_then_masked() {
    let tree = Tree::new();
    let absent = tree.at("home/.cache/not-yet/app");
    let masks = plan_on_disk(std::slice::from_ref(&absent), &[tree.at("home")]);
    assert_eq!(masks, Ok(vec![absent.clone()]));
    let metadata = fs::metadata(&absent).expect("建出来了");
    assert!(metadata.is_dir());
    assert_eq!(metadata.permissions().mode() & MODE_BITS, CREATED_DIR_MODE);
}

#[test]
fn missing_directory_the_sandbox_cannot_see_is_left_alone() {
    let tree = Tree::new();
    let absent = tree.at("elsewhere/app");
    let masks = plan_on_disk(std::slice::from_ref(&absent), &[tree.at("home")]);
    assert_eq!(masks, Ok(Vec::new()));
    assert!(!absent.exists(), "看不到的位置不替应用建目录");
}

#[test]
fn directory_that_cannot_be_created_refuses_the_call() {
    let tree = Tree::new();
    let locked = tree.at("home/locked");
    fs::create_dir(&locked).expect("建目录");
    let no_write = fs::Permissions::from_mode(NO_WRITE_DIR_MODE);
    fs::set_permissions(&locked, no_write).expect("改权限");
    // 以 root 跑测试时权限拦不住，这条用例验不了。
    if fs::create_dir(locked.join("probe")).is_ok() {
        return;
    }
    let masks = plan_on_disk(&[locked.join("app")], &[tree.at("home")]);
    assert_eq!(masks, Err(MaskFailure::CreateFailed));
    assert_eq!(MaskFailure::CreateFailed.log_code(), LOG_CREATE_FAILED);
}

#[test]
fn link_the_script_could_replace_refuses_the_call() {
    let tree = Tree::new();
    fs::create_dir_all(tree.at("data/config/app")).expect("建目录");
    symlink(tree.at("data/config"), tree.at("home/.linked")).expect("建链接");
    let masks = plan_on_disk(&[tree.at("home/.linked/app")], &[tree.at("home")]);
    let refused = MaskFailure::Refused(Refusal::LinkInsideRoot);
    assert_eq!(masks, Err(refused));
    assert_eq!(refused.log_code(), Refusal::LinkInsideRoot.log_code());
}

#[test]
fn link_inside_the_workspace_on_the_way_to_a_links_target_refuses_the_call() {
    let tree = Tree::new();
    // 工作区外面的链接 `out` 指到工作区里的 `home/a/b`；`home/a` 又是指到 `c` 的相对链接。
    fs::create_dir_all(tree.at("home/c/b/app")).expect("建目录");
    symlink("c", tree.at("home/a")).expect("建链接");
    symlink(tree.at("home/a/b"), tree.at("out")).expect("建链接");
    let protected = [tree.at("out/app")];

    let masks = plan_on_disk(&protected, &[tree.at("home")]);
    assert_eq!(masks, Err(MaskFailure::Refused(Refusal::LinkInsideRoot)));
    // 交进去的路径不包住 `home/a` 时，按真实路径遮。
    let masks = plan_on_disk(&protected, &[tree.at("home/c")]);
    assert_eq!(masks, Ok(vec![tree.at("home/c/b/app")]));
}

/// 夹具的路径不保证是真实路径；工作区照宿主的做法先解析成真实路径。返回工作区。
fn call_with_real_workspace() -> (CallFixture, PathBuf) {
    let mut call = CallFixture::new();
    let workspace = call.policy.writable_roots[0]
        .canonicalize()
        .expect("真实路径");
    call.policy.writable_roots[0] = workspace.clone();
    (call, workspace)
}

async fn run(
    launcher: &FakeLauncher,
    call: &CallFixture,
    protected: Option<Vec<PathBuf>>,
) -> Result<(), SandboxError> {
    let gate = ProbeGate::new();
    let command = call.command();
    let (launcher, groups) = (launcher.path(), no_groups());
    execute_guarded(&launcher, &gate, &groups, protected, command, &call.policy)
        .await
        .map(|_| ())
}

/// 假启动器收到的 `--mask` 的值，按出现顺序。
fn masked(launcher: &FakeLauncher) -> Vec<PathBuf> {
    let args = launcher.run_args().expect("run 被调用");
    args.windows(2)
        .filter(|pair| pair[0] == OPT_MASK)
        .map(|pair| PathBuf::from(&pair[1]))
        .collect()
}

#[tokio::test]
async fn launcher_is_told_to_mask_what_the_workspace_covers() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let (call, workspace) = call_with_real_workspace();
    let existing = workspace.join(".config/app");
    fs::create_dir_all(&existing).expect("建目录");
    let absent = workspace.join(".cache/app");
    // 第三个不在任何一条交进去的路径下面，也不存在：不遮、不建。
    let elsewhere = PathBuf::from("/nonexistent-for-mask-test/app");
    let protected = vec![existing.clone(), absent.clone(), elsewhere.clone()];

    let result = run(&launcher, &call, Some(protected)).await;
    assert!(result.is_ok(), "{result:?}");
    // 按路径排好；还不存在的那个先建出来了。
    assert_eq!(masked(&launcher), [absent.clone(), existing]);
    assert!(absent.is_dir());
    assert!(!elsewhere.exists());
}

#[tokio::test]
async fn nothing_is_masked_when_the_workspace_covers_no_protected_directory() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let (call, _workspace) = call_with_real_workspace();
    let tree = Tree::new();
    let protected = vec![tree.at("home/.config/app")];

    let result = run(&launcher, &call, Some(protected)).await;
    assert!(result.is_ok(), "{result:?}");
    assert_eq!(masked(&launcher), Vec::<PathBuf>::new());
}

#[tokio::test]
async fn call_is_not_run_when_the_list_was_never_registered() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let (call, _workspace) = call_with_real_workspace();
    let result = run(&launcher, &call, None).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert!(launcher.run_args().is_none(), "不得调启动器的 run");
}

#[tokio::test]
async fn call_is_not_run_when_the_workspace_is_a_protected_directory() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let (call, workspace) = call_with_real_workspace();
    let result = run(&launcher, &call, Some(vec![workspace])).await;
    assert!(matches!(result, Err(SandboxError::Setup)));
    assert!(launcher.run_args().is_none(), "不得调启动器的 run");
}
