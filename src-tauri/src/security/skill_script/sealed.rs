//! sealed 企业 Skill 的 `run_script`（api/12 §5、api/07 §9）。
//!
//! 顺序：请求校验 → 本地表（条目 sealed、未撤回、本设备有效安装、版本一致）→ `tool_call_id`
//! 账本占位 → 解密整份 `scripts/` 到 0700 临时目录 → 与本地 Skill 同一套沙盒 → 账本收尾 →
//! 覆写并删除临时目录。联网声明只取本地表里的 `public_meta.local_tools`，且只决定拿不到 WFP lease 时报错还是断网跑。

use super::error::SkillScriptError;
use super::service::{hex_fingerprint, SandboxRun, SkillScriptService};
use super::types::{ScriptWorkspace, SealedScriptExecuteRequest, SkillScriptExecuteResponse};
use super::validation::{resolve_script, sanitize_declared_hosts, validate_sealed_request};
use crate::enterprise_skills::replay_ledger::{self, ClaimOutcome, ReplayClaim};
use crate::enterprise_skills::scripts::{sha256_hex, ScriptManifest, ScriptVaultError};
use crate::enterprise_skills::store::{self, SealedRuntime};
use crate::enterprise_skills::types::{AVAILABILITY_REMOVED, BODY_ACCESS_SEALED};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
struct ArgumentsDigest<'a> {
    argv: &'a [String],
    path: &'a str,
    timeout_seconds: u64,
    version_uuid: &'a str,
}

/// `sha256(JCS({argv, path, timeout_seconds, version_uuid}))`；字段按字母序声明。
pub(super) fn arguments_hash(request: &SealedScriptExecuteRequest) -> String {
    let digest = ArgumentsDigest {
        argv: &request.argv,
        path: request.path.trim(),
        timeout_seconds: request.timeout_seconds,
        version_uuid: request.version_uuid.trim(),
    };
    sha256_hex(&serde_json::to_vec(&digest).unwrap_or_default())
}

#[derive(Serialize)]
struct FailureRecord<'a> {
    code: &'a str,
}

/// 脚本已经启动过（或无法判断是否启动）的失败才进账本；启动前失败允许重试。
fn started_before_failure(error: &SkillScriptError) -> bool {
    // 口径集中在 `SkillScriptError::may_have_started`：超时、超出内存上限、启动失败，以及
    // 遮挡结束后受保护目录恢复继承失败（`SKILL_SCRIPT_SANDBOX_RESTORE_FAILED`，
    // 恢复在脚本结束后才做，失败时脚本多半已跑完，不能当作没跑过而允许重放）。
    error.may_have_started()
}

impl SkillScriptService {
    pub async fn execute_sealed(
        &self,
        user_root: &Path,
        resource_dir: &Path,
        workspace: &ScriptWorkspace,
        request: SealedScriptExecuteRequest,
    ) -> Result<SkillScriptExecuteResponse, SkillScriptError> {
        validate_sealed_request(&request)?;
        let skill_uuid = request.skill_uuid.trim().to_ascii_lowercase();
        let version_uuid = request.version_uuid.trim().to_ascii_lowercase();
        let path = request.path.trim().to_string();

        let runtime = self
            .lookup_runtime(user_root, &skill_uuid, &version_uuid)
            .await?;
        let network_hosts = sanitize_declared_hosts(runtime.public_meta.declared_network_hosts());

        let claim = ReplayClaim {
            tool_call_id: request.tool_call_id.trim().to_string(),
            thread_id: request.thread_id.trim().to_string(),
            skill_uuid: skill_uuid.clone(),
            version_uuid: version_uuid.clone(),
            script_path: path.clone(),
            arguments_hash: arguments_hash(&request),
        };
        match self.claim(user_root, &claim).await? {
            ClaimOutcome::Fresh => {}
            ClaimOutcome::Conflict => return Err(SkillScriptError::Replayed),
            ClaimOutcome::Replay {
                status,
                result_json,
            } => return replay_response(&status, &result_json),
        }

        let tool_call_id = claim.tool_call_id.clone();
        let result = self
            .run_sealed(
                resource_dir,
                workspace,
                &skill_uuid,
                &version_uuid,
                &path,
                &request,
                &network_hosts,
            )
            .await;
        match &result {
            Ok(response) => {
                let encoded = serde_json::to_string(response).unwrap_or_default();
                self.finish(user_root, tool_call_id, Finish::Completed(encoded))
                    .await;
            }
            Err(error) if started_before_failure(error) => {
                let encoded = serde_json::to_string(&FailureRecord { code: error.code() })
                    .unwrap_or_default();
                self.finish(user_root, tool_call_id, Finish::Failed(encoded))
                    .await;
            }
            Err(_) => {
                self.finish(user_root, tool_call_id, Finish::Abandon).await;
            }
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_sealed(
        &self,
        resource_dir: &Path,
        workspace: &ScriptWorkspace,
        skill_uuid: &str,
        version_uuid: &str,
        path: &str,
        request: &SealedScriptExecuteRequest,
        network_hosts: &[String],
    ) -> Result<SkillScriptExecuteResponse, SkillScriptError> {
        let staging = tempfile::Builder::new()
            .prefix("stabledge-sealed-skill-")
            .tempdir()
            .map_err(|_| SkillScriptError::Execution)?;
        let manifest = self
            .materialize(skill_uuid, version_uuid, path, staging.path().to_path_buf())
            .await?;
        let skill_root = staging
            .path()
            .canonicalize()
            .map_err(|_| SkillScriptError::Execution)?;
        let script = resolve_script(&skill_root, path)?;
        let outcome = self
            .run_in_sandbox(
                resource_dir,
                workspace,
                SandboxRun {
                    skill_root: skill_root.clone(),
                    script,
                    argv: &request.argv,
                    timeout_seconds: request.timeout_seconds,
                    network_hosts,
                    fingerprint: hex_fingerprint(skill_uuid, path),
                },
            )
            .await;
        scrub_plaintext(&skill_root, &manifest);
        drop(staging);
        outcome
    }

    async fn lookup_runtime(
        &self,
        user_root: &Path,
        skill_uuid: &str,
        version_uuid: &str,
    ) -> Result<SealedRuntime, SkillScriptError> {
        let user_root = user_root.to_path_buf();
        let device_uuid = self.vault.device_uuid().to_string();
        let skill = skill_uuid.to_string();
        let runtime = tokio::task::spawn_blocking(move || {
            let conn = store::open(&user_root)?;
            store::sealed_runtime(&conn, &skill, &device_uuid)
        })
        .await
        .map_err(|e| SkillScriptError::Sealed(ScriptVaultError::Store(e.to_string())))?
        .map_err(|e| SkillScriptError::Sealed(ScriptVaultError::Store(e)))?
        .ok_or(SkillScriptError::NotFound)?;
        if runtime.body_access != BODY_ACCESS_SEALED {
            // readable 企业 Skill 走本地 Skill 目录的普通 run_script。
            return Err(SkillScriptError::NotFound);
        }
        if runtime.availability == AVAILABILITY_REMOVED {
            return Err(SkillScriptError::Sealed(
                ScriptVaultError::ArtifactNotAvailable,
            ));
        }
        if !runtime
            .installed_version_uuid
            .eq_ignore_ascii_case(version_uuid)
        {
            return Err(SkillScriptError::VersionMismatch);
        }
        Ok(runtime)
    }

    async fn claim(
        &self,
        user_root: &Path,
        claim: &ReplayClaim,
    ) -> Result<ClaimOutcome, SkillScriptError> {
        let user_root = user_root.to_path_buf();
        let claim = claim.clone();
        tokio::task::spawn_blocking(move || {
            let conn = store::open(&user_root)?;
            replay_ledger::claim(&conn, &claim)
        })
        .await
        .map_err(|e| SkillScriptError::Sealed(ScriptVaultError::Store(e.to_string())))?
        .map_err(|e| SkillScriptError::Sealed(ScriptVaultError::Store(e)))
    }

    async fn finish(&self, user_root: &Path, tool_call_id: String, finish: Finish) {
        let user_root = user_root.to_path_buf();
        let result = tokio::task::spawn_blocking(move || {
            let conn = store::open(&user_root)?;
            match finish {
                Finish::Completed(json) => replay_ledger::complete(&conn, &tool_call_id, &json),
                Finish::Failed(json) => replay_ledger::fail(&conn, &tool_call_id, &json),
                Finish::Abandon => replay_ledger::abandon(&conn, &tool_call_id),
            }
        })
        .await;
        if let Err(error) = result.map_err(|e| e.to_string()).and_then(|inner| inner) {
            tracing::warn!(
                error = %crate::security::redaction::redact_display(error),
                "sealed script replay ledger update failed"
            );
        }
    }

    async fn materialize(
        &self,
        skill_uuid: &str,
        version_uuid: &str,
        path: &str,
        into: std::path::PathBuf,
    ) -> Result<ScriptManifest, SkillScriptError> {
        let vault = self.vault.clone();
        let (skill, version, path) = (
            skill_uuid.to_string(),
            version_uuid.to_string(),
            path.to_string(),
        );
        tokio::task::spawn_blocking(move || -> Result<ScriptManifest, ScriptVaultError> {
            let manifest = vault
                .manifest(&skill, &version)?
                .ok_or(ScriptVaultError::ArtifactNotAvailable)?;
            if manifest.file(&path).is_none() {
                return Err(ScriptVaultError::ScriptNotFound);
            }
            vault.materialize(&skill, &version, &into)
        })
        .await
        .map_err(|e| SkillScriptError::Sealed(ScriptVaultError::Store(e.to_string())))?
        .map_err(SkillScriptError::Sealed)
    }
}

enum Finish {
    Completed(String),
    Failed(String),
    Abandon,
}

fn replay_response(
    status: &str,
    result_json: &str,
) -> Result<SkillScriptExecuteResponse, SkillScriptError> {
    if status == "completed" {
        if let Ok(mut response) = serde_json::from_str::<SkillScriptExecuteResponse>(result_json) {
            response.replayed = true;
            return Ok(response);
        }
    }
    // 上次以 Timeout / Execution 失败：不再重跑，把稳定重放状态交回模型。
    Err(SkillScriptError::Replayed)
}

/// 临时目录删除前先把明文覆写为零：SSD 上不保证物理擦除，但至少不让普通删除恢复工具直接读到源码。
fn scrub_plaintext(root: &Path, manifest: &ScriptManifest) {
    for file in &manifest.files {
        let target = root.join(&file.path);
        if let Ok(meta) = std::fs::metadata(&target) {
            let zeros = vec![0u8; meta.len() as usize];
            let _ = std::fs::write(&target, zeros);
        }
        let _ = std::fs::remove_file(&target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(argv: &[&str]) -> SealedScriptExecuteRequest {
        SealedScriptExecuteRequest {
            thread_id: "thread".into(),
            tool_call_id: "call".into(),
            skill_uuid: "11111111-1111-4111-8111-111111111111".into(),
            version_uuid: "22222222-2222-4222-8222-222222222222".into(),
            path: "scripts/run.py".into(),
            argv: argv.iter().map(|s| s.to_string()).collect(),
            timeout_seconds: 30,
        }
    }

    #[test]
    fn arguments_hash_is_stable_and_sensitive_to_argv() {
        assert_eq!(
            arguments_hash(&request(&["a"])),
            arguments_hash(&request(&["a"]))
        );
        assert_ne!(
            arguments_hash(&request(&["a"])),
            arguments_hash(&request(&["b"]))
        );
        assert_eq!(arguments_hash(&request(&[])).len(), 64);
    }

    #[test]
    fn replay_of_completed_result_is_marked_and_failed_runs_do_not_rerun() {
        let stored = SkillScriptExecuteResponse {
            status: "completed".into(),
            exit_code: 3,
            stdout: "out".into(),
            stderr: String::new(),
            duration_ms: 5,
            truncated: false,
            replayed: false,
        };
        let json = serde_json::to_string(&stored).unwrap();
        let replayed = replay_response("completed", &json).unwrap();
        assert!(replayed.replayed);
        assert_eq!(replayed.exit_code, 3);
        assert!(matches!(
            replay_response("failed", r#"{"code":"SKILL_SCRIPT_TIMEOUT"}"#),
            Err(SkillScriptError::Replayed)
        ));
    }

    #[test]
    fn only_post_spawn_failures_are_recorded() {
        assert!(started_before_failure(&SkillScriptError::Timeout));
        assert!(started_before_failure(&SkillScriptError::Execution));
        assert!(!started_before_failure(
            &SkillScriptError::SandboxUnavailable
        ));
        assert!(!started_before_failure(&SkillScriptError::Sealed(
            ScriptVaultError::KeyUnavailable("locked".into())
        )));
        assert!(!started_before_failure(
            &SkillScriptError::UnsupportedRuntime
        ));
    }

    #[test]
    fn scrub_overwrites_and_removes_materialized_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("scripts")).unwrap();
        std::fs::write(dir.path().join("scripts/run.py"), b"secret").unwrap();
        let manifest = ScriptManifest {
            skill_uuid: "s".into(),
            version_uuid: "v".into(),
            scripts_hash: String::new(),
            files: vec![crate::enterprise_skills::scripts::ManifestFile {
                content_hash: sha256_hex(b"secret"),
                path: "scripts/run.py".into(),
                size: 6,
            }],
        };
        scrub_plaintext(dir.path(), &manifest);
        assert!(!dir.path().join("scripts/run.py").exists());
    }
}
