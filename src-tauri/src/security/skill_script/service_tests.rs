//! 服务层越权拒绝：本地与 sealed 两条路径共用的 `run_in_sandbox` 必须把等于或落在受保护目录里的
//! 工作区挡在脚本启动前；包住受保护目录的工作区在 Windows、Linux 上遮挡后照常执行。

use super::*;
use crate::security::sandbox::ProtectedRoots;
#[cfg(not(feature = "me"))]
use crate::security::ApiKeyStore;
#[cfg(not(feature = "me"))]
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::fs;
use std::path::PathBuf;

const TIMEOUT_SECS: u64 = 30;
#[cfg(not(feature = "me"))]
const DEVICE_UUID: &str = "device";

#[cfg(not(feature = "me"))]
fn service(user_root: &Path) -> SkillScriptService {
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        user_root: user_root.to_path_buf(),
        ..Default::default()
    }));
    let keyring = Arc::new(ApiKeyStore::in_memory());
    let vault = Arc::new(ScriptVault::new(keyring, scope, DEVICE_UUID.into()));
    SkillScriptService::new(vault, None, CallTempHome::in_system_temp())
}

#[cfg(feature = "me")]
fn service(_user_root: &Path) -> SkillScriptService {
    SkillScriptService::new(None, CallTempHome::in_system_temp())
}

#[tokio::test]
async fn protected_workspace_is_rejected_before_the_script_starts() {
    let tmp = tempfile::tempdir().unwrap();
    let resources = tmp.path().join("resources");
    let python = crate::runtime_bin::python_exe(&resources);
    fs::create_dir_all(python.parent().unwrap()).unwrap();
    fs::write(&python, b"fixture").unwrap();
    let skill_root = tmp.path().join("skill");
    let script = skill_root.join("scripts").join("run.py");
    fs::create_dir_all(script.parent().unwrap()).unwrap();
    fs::write(&script, "print('x')").unwrap();
    let home = tmp.path().join("home");
    let app_data = home.join("AppData").join("StablEdge");
    let inside = app_data.join("inner");
    fs::create_dir_all(&inside).unwrap();

    let service = service(&tmp.path().join("user"));
    let attempt = |root: PathBuf| {
        let workspace = ScriptWorkspace {
            root,
            protected: ProtectedRoots::new(vec![app_data.clone()]),
        };
        let run = SandboxRun {
            skill_root: skill_root.clone(),
            script: script.clone(),
            argv: &[],
            timeout_seconds: TIMEOUT_SECS,
            network_hosts: &[],
            fingerprint: hex_fingerprint("skill", "scripts/run.py"),
        };
        let (service, resources) = (&service, &resources);
        async move {
            service
                .run_in_sandbox(resources, &workspace, run)
                .await
                .unwrap_err()
        }
    };
    // 等于或落在受保护目录里：脚本启动前就拒绝。
    for root in [app_data.clone(), inside] {
        let error = attempt(root).await;
        assert!(matches!(error, SkillScriptError::WorkspaceProtected));
        assert_eq!(error.code(), "SKILL_SCRIPT_WORKSPACE_PROTECTED");
    }
    // 包住受保护目录：Windows、Linux 后端遮挡后照常往下走（这里的假 python 起不来，Linux 上还没有启动器、
    // 名单也没登记：错在启动而不是拒绝）。
    #[cfg(any(windows, target_os = "linux"))]
    assert!(!matches!(
        attempt(home).await,
        SkillScriptError::WorkspaceProtected
    ));
}
