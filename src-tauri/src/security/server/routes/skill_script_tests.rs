use super::*;

#[test]
fn missing_network_setup_is_not_marked_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::SandboxNetworkSetupRequired);
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED");
    assert!(!error.retryable);
}

#[cfg(target_os = "linux")]
#[test]
fn linux_sandbox_unavailable_is_not_marked_retryable() {
    let (_, Json(error)) = route_error(SkillScriptError::SandboxUnavailable);
    assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_UNAVAILABLE");
    assert!(!error.retryable);
}

#[cfg(not(target_os = "linux"))]
#[test]
fn sandbox_unavailable_stays_retryable_off_linux() {
    let (_, Json(error)) = route_error(SkillScriptError::SandboxUnavailable);
    assert!(error.retryable);
}

/// 本机应用目录在内存文件系统上：不换地方重试多少次都一样。
#[test]
fn memory_backed_temp_dir_is_not_marked_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::SandboxTempOnMemoryFs);
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS");
    assert!(!error.retryable);
}

/// 工作区和调用临时目录叠在一起：要换项目目录，重试多少次都一样。
#[test]
fn workspace_overlapping_the_sandbox_temp_is_not_marked_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::WorkspaceOverlapsSandboxTemp);
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error.code, "SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP");
    assert!(!error.retryable);
}

#[test]
fn protected_workspace_is_unprocessable_and_not_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::WorkspaceProtected);
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error.code, "SKILL_SCRIPT_WORKSPACE_PROTECTED");
    assert!(!error.retryable);
}

#[test]
fn snapshot_prepare_timeout_is_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::SnapshotPrepareTimeout);
    assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(error.code, "SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT");
    assert!(error.retryable);
}

#[test]
fn sandbox_preparing_is_retryable_and_reports_progress() {
    let (status, Json(error)) = route_error(SkillScriptError::SandboxPreparing { processed: 7 });
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_PREPARING");
    assert!(error.retryable);
    assert_eq!(error.progress, Some(7));
    let (_, Json(busy)) = route_error(SkillScriptError::SandboxNetworkBusy);
    assert!(busy.retryable && busy.progress.is_none());
}

#[test]
fn resumed_preparation_is_retryable_reports_progress_and_says_so() {
    let (status, Json(error)) =
        route_error(SkillScriptError::SandboxPrepareResuming { processed: 11 });
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING");
    assert!(error.retryable);
    assert_eq!(error.progress, Some(11));
    assert!(error.message.contains("interrupted"));
}

#[test]
fn incomplete_mask_is_not_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::SandboxMaskIncomplete);
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(error.code, "SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE");
    assert!(!error.retryable);
}

/// 超出沙箱内存上限：原样重跑还是超，不可重试；进度、原因两格都不填。
#[test]
fn memory_limit_is_unprocessable_and_not_retryable() {
    let (status, Json(error)) = route_error(SkillScriptError::MemoryLimitExceeded);
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error.code, "SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED");
    assert!(!error.retryable);
    assert!(error.progress.is_none() && error.reason.is_none());
    assert!(error.message.contains("memory"));
}

#[test]
fn configured_projects_home_is_the_global_script_workspace() {
    let home = Path::new("D:/projects");
    assert_eq!(
        script_workspace(&ThreadScope::Global, Some(home)),
        Some(home.to_path_buf())
    );
    assert_eq!(script_workspace(&ThreadScope::Global, None), None);
}

#[test]
fn project_scope_keeps_its_bound_workspace() {
    let root = PathBuf::from("D:/project-a");
    let global_home = Path::new("D:/projects");
    assert_eq!(
        script_workspace(
            &ThreadScope::Local { root: root.clone() },
            Some(global_home)
        ),
        Some(root)
    );
}
