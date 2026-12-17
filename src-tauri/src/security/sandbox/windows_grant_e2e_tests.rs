//! 固定身份 + 持久授权的真机用例（真起 AppContainer，不需要管理员），登记与标记都在临时目录：
//!
//! - 同一工作区连跑两次：第一次铺完登记为 `Complete`，第二次复用同一个 profile、不再铺（登记文件
//!   没被重写），撤掉之后整棵树与运行前逐项一致。
//! - 应用数据里有显式允许（有人给 config.json 授了 ALL APPLICATION PACKAGES）：启动前核验不通过，
//!   返回 `MaskIncomplete`，脚本没启动，P 恢复继承、标记删掉。
//!
//! 运行：`cargo test --lib grant_e2e -- --ignored`。

use super::appcontainer_tests::{assert_probe, PROBE_SCRIPT, TIMEOUT_SECS};
use super::detach_e2e_tests::{masked, python, python_command, revoke, rig, sandbox_policy};
use super::test_support::{context as temp_context, images, protected, walk};
use crate::security::sandbox::windows::execute_masked_with;
use crate::security::sandbox::windows_grant_store::{GrantState, GrantStore};
use crate::security::sandbox::windows_identity::WorkspaceIdentity;
use crate::security::sandbox::SandboxError;
use std::fs;

/// ALL APPLICATION PACKAGES：任何 AppContainer 进程的令牌里都有。
const ALL_APP_PACKAGES: &str = "S-1-15-2-1";

#[tokio::test]
#[ignore = "launches AppContainer processes; needs the bundled Python runtime"]
async fn second_run_reuses_the_fixed_profile_and_persistent_grant() {
    let (python, runtime_root) = python();
    let r = rig();
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&r.home);
    let before = images(&paths);
    let policy = sandbox_policy(&r, Some(&runtime_root), TIMEOUT_SECS);
    let masked = masked(&r);

    let first = execute_masked_with(
        python_command(&r, &python, &runtime_root, PROBE_SCRIPT),
        &policy,
        &masked,
        temp_context(&journal),
    )
    .await
    .unwrap();
    assert_eq!(first.exit_code, 0, "{}", first.stderr);
    assert_probe(&first.stdout);

    let identity = WorkspaceIdentity::resolve(&r.home).unwrap();
    let store = GrantStore::new(temp_context(&journal).grants_dir().to_path_buf());
    let record = store
        .load(&identity.digest)
        .expect("首次运行后应有授权登记");
    assert_eq!(record.state, GrantState::Complete);
    assert_eq!(record.profile_name, identity.profile_name);
    let written = fs::metadata(store.file(&identity.digest))
        .unwrap()
        .modified()
        .unwrap();

    let second = execute_masked_with(
        python_command(&r, &python, &runtime_root, PROBE_SCRIPT),
        &policy,
        &masked,
        temp_context(&journal),
    )
    .await
    .unwrap();
    assert_eq!(second.exit_code, 0, "{}", second.stderr);
    assert_probe(&second.stdout);
    assert_eq!(store.load(&identity.digest), Some(record), "第二次不应重铺");
    let rewritten = fs::metadata(store.file(&identity.digest))
        .unwrap()
        .modified()
        .unwrap();
    assert_eq!(rewritten, written, "登记文件不应被重写");
    assert!(!protected(&r.app_data));
    assert!(temp_context(&journal).journal().entries().is_empty());

    revoke(&r, &journal);
    assert!(store.load(&identity.digest).is_none());
    assert_eq!(images(&paths), before);
}

#[tokio::test]
#[ignore = "launches AppContainer processes; needs the bundled Python runtime"]
async fn explicit_allow_in_app_data_fails_closed_before_launch() {
    let (python, runtime_root) = python();
    let r = rig();
    let config = r.app_data.join("config.json");
    let granted = std::process::Command::new("icacls")
        .arg(&config)
        .arg("/grant")
        .arg(format!("*{ALL_APP_PACKAGES}:(R)"))
        .status()
        .unwrap();
    assert!(granted.success());
    let journal = tempfile::tempdir().unwrap();
    let paths = walk(&r.home);
    let before = images(&paths);
    let marker = r.exempt.join("started.txt");
    let script = format!("open(r'{}', 'w').write('started')", marker.display());

    let result = execute_masked_with(
        python_command(&r, &python, &runtime_root, &script),
        &sandbox_policy(&r, Some(&runtime_root), TIMEOUT_SECS),
        &masked(&r),
        temp_context(&journal),
    )
    .await;
    match result {
        Err(SandboxError::MaskIncomplete) => {}
        Err(other) => panic!("expected SANDBOX_MASK_INCOMPLETE, got {other}"),
        Ok(_) => panic!("expected SANDBOX_MASK_INCOMPLETE, got a finished run"),
    }
    assert!(!marker.exists(), "核验不通过时脚本不应启动");
    assert!(!protected(&r.app_data), "P 应恢复继承");
    assert!(temp_context(&journal).journal().entries().is_empty());

    revoke(&r, &journal);
    assert_eq!(images(&paths), before);
}
