//! 配真启动器的端到端用例：三平台共用的那道检查（`protected.rs`）算出来的被包住的目录，并进 Linux 的
//! 名单以后真启动器照着遮。插件数据根配在数据根外面、又落在工作区里时走的就是这条路。`#[ignore]`，前提
//! 和 `linux_e2e_tests.rs` 一样。

use std::fs;

use super::{call_with_real_workspace, run};
use crate::security::sandbox::linux_protected::with_contained;
use crate::security::sandbox::ProtectedRoots;

const LOGIN_STATE: &str = "plugin-login-state\n";

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn directory_listed_only_by_the_shared_check_is_hidden_from_the_script() {
    let (call, workspace) = call_with_real_workspace();
    let own = workspace.join(".config/app");
    let plugin_data = workspace.join("plugin-data");
    for dir in [&own, &plugin_data] {
        fs::create_dir_all(dir).expect("建目录");
    }
    fs::write(plugin_data.join("cookies.txt"), LOGIN_STATE).expect("写文件");

    let shared = ProtectedRoots::new(vec![plugin_data.clone()]);
    let found = shared.contained_in(&workspace);
    assert_eq!(found.len(), 1);
    let protected = with_contained(vec![own], &found).expect("并得进");

    let script = "cat plugin-data/cookies.txt 2>/dev/null || echo unreadable; \
                  ls -A plugin-data | wc -l; \
                  echo x 2>/dev/null > plugin-data/planted || echo unwritable; \
                  mv plugin-data plugin-moved 2>/dev/null || echo unmovable; \
                  echo beside > beside.txt";
    let output = run(&call, protected, script).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, "unreadable\n0\nunwritable\nunmovable\n");

    let kept = fs::read_to_string(plugin_data.join("cookies.txt")).expect("文件还在");
    assert_eq!(kept, LOGIN_STATE);
    assert!(
        !plugin_data.join("planted").exists(),
        "遮住的目录里不得出现新文件"
    );
    assert!(!workspace.join("plugin-moved").exists());
    assert!(workspace.join("beside.txt").is_file());
}
