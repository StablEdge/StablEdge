//! 配真启动器的端到端用例：宿主算出 `--mask`，真启动器照着遮。全部 `#[ignore]`，前提和
//! `linux_e2e_tests.rs` 一样（环境变量给启动器路径，系统临时目录在磁盘上）。
//!
//! 运行：`STABLEDGE_SBX_E2E_BIN=<路径> cargo test --lib security::sandbox::linux::e2e_mask_tests -- --ignored`

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use super::super::linux_probe::ProbeGate;
use super::super::linux_test_support::CallFixture;
use super::e2e_tests::{bash, real_launcher};
use super::{execute_guarded, no_groups};
use crate::security::exec::OneshotOutput;

const SECRET: &str = "app-secret\n";
const MODE_BITS: u32 = 0o777;
const PRIVATE_DIR_MODE: u32 = 0o700;

/// 启动器只遮真实路径上的目录；夹具的路径不保证是，工作区先解析。返回工作区。
fn call_with_real_workspace() -> (CallFixture, PathBuf) {
    let mut call = CallFixture::new();
    let workspace = call.policy.writable_roots[0]
        .canonicalize()
        .expect("真实路径");
    call.policy.writable_roots[0] = workspace.clone();
    (call, workspace)
}

async fn run(call: &CallFixture, protected: Vec<PathBuf>, script: &str) -> OneshotOutput {
    let gate = ProbeGate::new();
    let command = bash(call, script);
    let launcher = real_launcher();
    let (groups, protected) = (no_groups(), Some(protected));
    execute_guarded(&launcher, &gate, &groups, protected, command, &call.policy)
        .await
        .expect("run")
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn masked_directory_is_empty_inside_and_cannot_be_written_or_moved() {
    let (call, workspace) = call_with_real_workspace();
    let app = workspace.join(".config/app");
    fs::create_dir_all(&app).expect("建目录");
    fs::write(app.join("secret.txt"), SECRET).expect("写文件");

    let script = "ls -A .config/app | wc -l; \
                  cat .config/app/secret.txt 2>/dev/null || echo unreadable; \
                  echo x 2>/dev/null > .config/app/planted || echo unwritable; \
                  mv .config .config-moved 2>/dev/null || echo unmovable; \
                  echo beside > beside.txt";
    let output = run(&call, vec![app.clone()], script).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, "0\nunreadable\nunwritable\nunmovable\n");

    let secret = fs::read_to_string(app.join("secret.txt")).expect("文件还在");
    assert_eq!(secret, SECRET);
    assert!(!app.join("planted").exists(), "遮住的目录里不得出现新文件");
    assert!(!workspace.join(".config-moved").exists());
    // 没遮的地方照常写得进。
    assert!(workspace.join("beside.txt").is_file());
}

#[tokio::test]
#[ignore = "需要已被 AppArmor 放行的启动器，见文件头"]
async fn missing_directory_is_made_by_the_host_and_the_script_cannot_fill_it() {
    let (call, workspace) = call_with_real_workspace();
    let absent = workspace.join(".cache/app");

    let script = "echo x 2>/dev/null > .cache/app/planted || echo unwritable; \
                  mkdir .cache/app/sub 2>/dev/null || echo no-subdir; \
                  echo kept > .cache/beside.txt";
    let output = run(&call, vec![absent.clone()], script).await;
    assert_eq!(output.exit_code, 0, "stderr: {}", output.stderr);
    assert_eq!(output.stdout, "unwritable\nno-subdir\n");

    let metadata = fs::metadata(&absent).expect("宿主先建出来了");
    assert_eq!(metadata.permissions().mode() & MODE_BITS, PRIVATE_DIR_MODE);
    let inside = fs::read_dir(&absent).expect("读目录").count();
    assert_eq!(inside, 0, "遮住的目录里不得出现东西");
    assert!(workspace.join(".cache/beside.txt").is_file());
}

/// 共用检查（`protected.rs`）算出来的被包住的目录也照着遮。
#[path = "linux_mask_contained_e2e_tests.rs"]
mod contained;
/// 工作区包住本机应用目录、调用临时目录和 Skill 快照都在里面的那一种。
#[path = "linux_mask_temp_e2e_tests.rs"]
mod temp;
