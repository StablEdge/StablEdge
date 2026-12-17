//! 共用检查（`protected.rs`）算出来的「被可写根包住的受保护目录」怎么并进 Linux 的名单：应用数据类的
//! 照遮，安装目录类的不执行；并进去以后假启动器收到什么。

use std::fs;
use std::path::PathBuf;

use super::super::linux::{execute_guarded, no_groups};
use super::super::linux_args::OPT_MASK;
use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::{CallFixture, FakeLauncher, PROBE_USABLE};
use super::super::protected::{ContainedProtected, ProtectedKind};
use super::super::{ProtectedRoots, SandboxError};
use super::with_contained;

const RUN_OK: &str = "exit 0";
const WORKSPACE: &str = "/home/u";
const OWN_DIR: &str = "/home/u/.config/app";
const PLUGIN_DATA: &str = "/home/u/plugin-data";
const INSTALL_DIR: &str = "/home/u/repo/target/debug";

fn contained(path: &str, kind: ProtectedKind) -> ContainedProtected {
    ContainedProtected {
        writable_root: PathBuf::from(WORKSPACE),
        path: PathBuf::from(path),
        kind,
    }
}

#[test]
fn app_data_directories_from_the_shared_check_join_the_list() {
    let own = vec![PathBuf::from(OWN_DIR)];
    let extra = [contained(PLUGIN_DATA, ProtectedKind::AppData)];
    let all = with_contained(own, &extra).expect("并得进");
    assert_eq!(all, [PathBuf::from(OWN_DIR), PathBuf::from(PLUGIN_DATA)]);
}

#[test]
fn the_list_is_unchanged_when_the_shared_check_found_nothing() {
    let own = vec![PathBuf::from(OWN_DIR)];
    let all = with_contained(own.clone(), &[]).expect("并得进");
    assert_eq!(all, own);
}

/// 安装目录只该拒写，Linux 的启动器做不到：有一个就不执行，不是「遮不了就不遮、照样跑」。
#[test]
fn an_install_directory_inside_the_workspace_stops_the_call() {
    let extra = [
        contained(PLUGIN_DATA, ProtectedKind::AppData),
        contained(INSTALL_DIR, ProtectedKind::Install),
    ];
    let result = with_contained(vec![PathBuf::from(OWN_DIR)], &extra);
    assert!(matches!(result, Err(SandboxError::WorkspaceProtected)));
}

/// 从共用检查一路走到启动器的参数：工作区包住一处只在共用名单里的目录（配到数据根外面的插件数据根
/// 就是这样），启动器被要求连它一起遮。
#[tokio::test]
async fn a_directory_only_the_shared_check_lists_is_masked_too() {
    let launcher = FakeLauncher::new(PROBE_USABLE, RUN_OK);
    let mut call = CallFixture::new();
    let workspace = call.policy.writable_roots[0]
        .canonicalize()
        .expect("真实路径");
    call.policy.writable_roots[0] = workspace.clone();
    let own = workspace.join(".config/app");
    let plugin_data = workspace.join("plugin-data");
    for dir in [&own, &plugin_data] {
        fs::create_dir_all(dir).expect("建目录");
    }

    let shared = ProtectedRoots::new(vec![plugin_data.clone()]);
    let found = shared.contained_in(&workspace);
    assert_eq!(found.len(), 1);
    let protected = with_contained(vec![own.clone()], &found).expect("并得进");

    let gate = ProbeGate::new();
    let command = call.command();
    let result = execute_guarded(
        &launcher.path(),
        &gate,
        &no_groups(),
        Some(protected),
        command,
        &call.policy,
    )
    .await
    .map(|_| ());
    assert!(result.is_ok(), "{result:?}");
    let args = launcher.run_args().expect("run 被调用");
    let masked: Vec<PathBuf> = args
        .windows(2)
        .filter(|pair| pair[0] == OPT_MASK)
        .map(|pair| PathBuf::from(&pair[1]))
        .collect();
    assert_eq!(masked, [own, plugin_data]);
}
