//! 断开继承在失败路径上的真机用例（真起 AppContainer，不需要管理员）：超时、启动失败都同样恢复
//! 原样，残留标记删掉。夹具与正常路径共用 `windows_detach_e2e_tests.rs`；先按登记撤掉工作区上的
//! 持久授权再比整棵树 DACL。
//!
//! 运行：`cargo test --lib windows_acl_deny -- --ignored`。残留标记与授权登记写到临时目录。

use super::appcontainer_tests::TIMEOUT_SECS;
use super::detach_e2e_tests::{masked, python, python_command, revoke, rig, sandbox_policy};
use super::test_support::{context as temp_context, images, walk};
use crate::security::sandbox::windows::execute_masked_with;
use crate::security::sandbox::{SandboxCommand, SandboxError};
use std::fs;

/// 超时用例：脚本睡得比超时久得多。
const SHORT_TIMEOUT_SECS: u64 = 2;
const LONG_SLEEP_SECS: u64 = 30;

/// (e) 超时：进程随 job 句柄关闭被杀，遮挡照样恢复。
#[tokio::test]
#[ignore = "launches AppContainer processes; needs the bundled Python runtime"]
async fn timeout_still_restores_inheritance() {
    let (python, runtime_root) = python();
    let r = rig();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&r.home);
    let before = images(&paths);
    let script = format!("import time\ntime.sleep({LONG_SLEEP_SECS})");
    let result = execute_masked_with(
        python_command(&r, &python, &runtime_root, &script),
        &sandbox_policy(&r, Some(&runtime_root), SHORT_TIMEOUT_SECS),
        &masked(&r),
        temp_context(&journal),
    )
    .await;
    match result {
        Err(SandboxError::Timeout) => {}
        Err(other) => panic!("expected SANDBOX_TIMEOUT, got {other}"),
        Ok(_) => panic!("expected SANDBOX_TIMEOUT, got a finished run"),
    }
    assert!(temp_context(&journal).journal().entries().is_empty());
    revoke(&r, &journal);
    assert_eq!(images(&paths), before);
}

/// (e) 启动失败（程序不是可执行文件）：遮挡照样恢复。不需要 Python。
#[tokio::test]
#[ignore = "creates a transient AppContainer profile"]
async fn spawn_failure_still_restores_inheritance() {
    let r = rig();
    let bin = r.tmp.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let program = bin.join("not-a-program.exe");
    fs::write(&program, b"not a PE image").unwrap();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&r.home);
    let before = images(&paths);
    let command = SandboxCommand {
        program,
        args: Vec::new(),
        cwd: r.home.clone(),
        env: Vec::new(),
    };
    let result = execute_masked_with(
        command,
        &sandbox_policy(&r, None, TIMEOUT_SECS),
        &masked(&r),
        temp_context(&journal),
    )
    .await;
    match result {
        Err(SandboxError::Spawn) => {}
        Err(other) => panic!("expected SANDBOX_SPAWN_FAILED, got {other}"),
        Ok(_) => panic!("expected SANDBOX_SPAWN_FAILED, got a finished run"),
    }
    assert!(temp_context(&journal).journal().entries().is_empty());
    revoke(&r, &journal);
    assert_eq!(images(&paths), before);
}
