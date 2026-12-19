use super::*;

/// Me 没有 sealed 路径，防重放码仍须与团队版同值（前端错误码表两边共用）。
#[cfg(feature = "me")]
#[test]
fn replayed_code_matches_team_value() {
    assert_eq!(SkillScriptError::Replayed.code(), "SKILL_TOOL_REPLAYED");
    assert_eq!(
        SkillScriptError::Replayed.status(),
        axum::http::StatusCode::CONFLICT
    );
}

#[cfg(not(feature = "me"))]
#[test]
fn sealed_errors_surface_stable_vault_codes() {
    let error = SkillScriptError::Sealed(ScriptVaultError::ArtifactNotAvailable);
    assert_eq!(error.code(), "SKILL_ARTIFACT_NOT_AVAILABLE");
    assert_eq!(error.status(), axum::http::StatusCode::CONFLICT);
    let error = SkillScriptError::Sealed(ScriptVaultError::ScriptNotFound);
    assert_eq!(error.code(), "SKILL_SCRIPT_NOT_FOUND");
    assert_eq!(error.status(), axum::http::StatusCode::NOT_FOUND);
    let error = SkillScriptError::Sealed(ScriptVaultError::KeyUnavailable("x".into()));
    assert_eq!(error.code(), "SKILL_SCRIPT_KEY_UNAVAILABLE");
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(SkillScriptError::Replayed.code(), "SKILL_TOOL_REPLAYED");
}

#[test]
fn network_setup_error_is_actionable_and_stable() {
    let error = SkillScriptError::SandboxNetworkSetupRequired;
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_NETWORK_SETUP_REQUIRED");
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert!(error.to_string().contains("Settings > Agent"));
}

#[test]
fn outdated_network_helper_maps_to_its_own_repair_code() {
    let error = map_sandbox_error(SandboxError::NetworkHelperOutdated);
    assert!(matches!(
        error,
        SkillScriptError::SandboxNetworkHelperOutdated
    ));
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_NETWORK_HELPER_OUTDATED");
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert!(error.to_string().contains("repair"));
}

#[test]
fn memory_backed_temp_dir_says_what_to_change() {
    let error = SkillScriptError::SandboxTempOnMemoryFs;
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS");
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_ne!(error.code(), SkillScriptError::SandboxUnavailable.code());
    assert!(error.to_string().contains("XDG_DATA_HOME"));
}

#[test]
fn workspace_overlapping_the_sandbox_temp_says_what_to_change() {
    let error = SkillScriptError::WorkspaceOverlapsSandboxTemp;
    assert_eq!(error.code(), "SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP");
    assert_eq!(error.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
    assert_ne!(error.code(), SkillScriptError::WorkspaceUnavailable.code());
    assert!(error.to_string().contains("project folder"));
}

#[test]
fn missing_bash_names_git_for_windows_only_on_windows() {
    let error = SkillScriptError::BashRuntimeNotFound;
    assert_eq!(error.code(), "SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND");
    let message = error.to_string();
    assert_eq!(
        message.contains("Git for Windows"),
        cfg!(target_os = "windows")
    );
    #[cfg(target_os = "windows")]
    assert_eq!(message, "Git Bash was not found; install Git for Windows");
    #[cfg(not(target_os = "windows"))]
    assert_eq!(message, "bash was not found on this system");
}

#[test]
fn oversized_snapshot_is_a_stable_unprocessable_error() {
    let error = SkillScriptError::SnapshotTooLarge;
    assert_eq!(error.code(), "SKILL_SCRIPT_SNAPSHOT_TOO_LARGE");
    assert_eq!(error.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
}

#[test]
fn overlong_snapshot_path_has_its_own_stable_code() {
    let error = SkillScriptError::SnapshotPathTooLong;
    assert_eq!(error.code(), "SKILL_SCRIPT_SNAPSHOT_PATH_TOO_LONG");
    assert_eq!(error.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
}

#[test]
fn protected_workspace_is_a_stable_unprocessable_error() {
    let error = map_sandbox_error(SandboxError::WorkspaceProtected);
    assert!(matches!(error, SkillScriptError::WorkspaceProtected));
    assert_eq!(error.code(), "SKILL_SCRIPT_WORKSPACE_PROTECTED");
    assert_eq!(error.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        sandbox_error_code(&SandboxError::WorkspaceProtected),
        "WORKSPACE_PROTECTED"
    );
}

#[test]
fn acl_restore_failure_has_its_own_stable_code() {
    let error = map_sandbox_error(SandboxError::AclRestore);
    assert!(matches!(error, SkillScriptError::SandboxRestoreFailed));
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_RESTORE_FAILED");
    assert_eq!(
        error.status(),
        axum::http::StatusCode::INTERNAL_SERVER_ERROR
    );
    assert_eq!(
        sandbox_error_code(&SandboxError::AclRestore),
        "ACL_RESTORE_FAILED"
    );
    assert_eq!(
        SandboxError::AclRestore.to_string(),
        "SANDBOX_ACL_RESTORE_FAILED"
    );
}

/// 整组内存超限有自己的码，不落进「启动失败」的兜底；脚本肯定跑过，所以算「可能已启动」。
#[test]
fn memory_limit_has_its_own_stable_code_and_counts_as_started() {
    let error = map_sandbox_error(SandboxError::MemoryLimitExceeded);
    assert!(matches!(error, SkillScriptError::MemoryLimitExceeded));
    assert_eq!(error.code(), "SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED");
    assert_ne!(error.code(), SkillScriptError::Execution.code());
    assert_ne!(error.code(), SkillScriptError::Timeout.code());
    assert_eq!(error.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
    assert!(error.may_have_started());
    assert!(error.to_string().contains("memory"));
    assert_eq!(
        sandbox_error_code(&SandboxError::MemoryLimitExceeded),
        "MEMORY_LIMIT_EXCEEDED"
    );
    assert_eq!(
        SandboxError::MemoryLimitExceeded.to_string(),
        "SANDBOX_MEMORY_LIMIT_EXCEEDED"
    );
}

#[test]
fn incomplete_mask_fails_closed_without_starting_the_script() {
    let error = map_sandbox_error(SandboxError::MaskIncomplete);
    assert!(matches!(error, SkillScriptError::SandboxMaskIncomplete));
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE");
    assert_eq!(
        error.status(),
        axum::http::StatusCode::INTERNAL_SERVER_ERROR
    );
    assert!(!error.may_have_started());
    assert_eq!(
        sandbox_error_code(&SandboxError::MaskIncomplete),
        "MASK_INCOMPLETE"
    );
}

#[test]
fn preparing_and_network_busy_carry_their_own_codes() {
    let error = map_sandbox_error(SandboxError::Preparing { processed: 42 });
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_PREPARING");
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert!(error.to_string().contains("42"));
    assert!(!error.may_have_started());
    let error = map_sandbox_error(SandboxError::NetworkModeConflict);
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_NETWORK_BUSY");
    assert_eq!(error.status(), axum::http::StatusCode::CONFLICT);
    assert_eq!(
        sandbox_error_code(&SandboxError::NetworkModeConflict),
        "NETWORK_MODE_CONFLICT"
    );
}

#[test]
fn interrupted_preparation_says_it_is_resuming() {
    let error = map_sandbox_error(SandboxError::PrepareResuming { processed: 9 });
    assert!(matches!(
        error,
        SkillScriptError::SandboxPrepareResuming { processed: 9 }
    ));
    assert_eq!(error.code(), "SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING");
    assert_ne!(
        error.code(),
        SkillScriptError::SandboxPreparing { processed: 9 }.code()
    );
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert!(!error.may_have_started());
    let message = error.to_string();
    for phrase in [
        "not ready yet",
        "interrupted",
        "resuming",
        "has not started",
        "retry",
    ] {
        assert!(message.contains(phrase), "{phrase} missing: {message}");
    }
    assert!(message.contains('9'));
    assert_eq!(
        sandbox_error_code(&SandboxError::PrepareResuming { processed: 9 }),
        "PREPARE_RESUMING"
    );
    assert_eq!(
        SandboxError::PrepareResuming { processed: 9 }.to_string(),
        "SANDBOX_PREPARE_RESUMING"
    );
}

#[test]
fn snapshot_prepare_timeout_is_distinct_from_the_script_timeout() {
    let error = SkillScriptError::SnapshotPrepareTimeout;
    assert_eq!(error.code(), "SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT");
    assert_ne!(error.code(), SkillScriptError::Timeout.code());
    assert_eq!(error.status(), axum::http::StatusCode::GATEWAY_TIMEOUT);
    assert!(error.to_string().contains("retry"));
}
