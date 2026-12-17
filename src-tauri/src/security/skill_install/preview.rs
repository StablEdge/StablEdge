//! 安装预览：按来源对应的 [`StagingLimits`] 落 staging、交 sidecar 校验、登记预览会话。

use super::staging::prepare_source;
use super::*;

/// 用户安装预览每个候选最多列出的文件数（Q-75）；其余只给总数。
pub(super) const PREVIEW_FILES_MAX: usize = 200;

/// 预览展示的文件清单与是否截断：用户安装按 [`PREVIEW_FILES_MAX`] 截断，企业同步照旧全量。
pub(super) fn preview_files(
    files: &[SkillInstallFile],
    enterprise_sync: bool,
) -> (Vec<SkillInstallFile>, bool) {
    let truncated = !enterprise_sync && files.len() > PREVIEW_FILES_MAX;
    let shown = if truncated {
        &files[..PREVIEW_FILES_MAX]
    } else {
        files
    };
    (shown.to_vec(), truncated)
}

impl SkillInstallService {
    /// 用户发起的安装预览（前端命令 / 安全网关路由），按 [`StagingLimits::LOCAL_INSTALL`] 校验。
    pub async fn preview(
        &self,
        request: SkillInstallPreviewRequest,
    ) -> Result<SkillInstallPreviewResult, SkillInstallError> {
        self.preview_with_limits(request, StagingLimits::LOCAL_INSTALL, false)
            .await
    }

    /// 企业 readable 整包下行的预览，按 [`StagingLimits::ENTERPRISE_SYNC`]（与 UB 对齐）校验。
    /// 只供宿主内部的企业同步调用，不对前端暴露，用户无法借此绕过本地安装上限。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) async fn preview_enterprise_sync(
        &self,
        request: SkillInstallPreviewRequest,
    ) -> Result<SkillInstallPreviewResult, SkillInstallError> {
        self.preview_with_limits(request, StagingLimits::ENTERPRISE_SYNC, true)
            .await
    }

    async fn preview_with_limits(
        &self,
        request: SkillInstallPreviewRequest,
        limits: StagingLimits,
        enterprise_sync: bool,
    ) -> Result<SkillInstallPreviewResult, SkillInstallError> {
        let _scope_guard = self.scope_gate.lock().await;
        let account = self.active_account()?;
        self.prune_expired().await;
        let token = uuid::Uuid::new_v4().to_string();
        let preview_root = account.staging_root.join(&token);
        let prepared = match prepare_source(&request.source, &preview_root, limits).await {
            Ok(value) => value,
            Err(error) => {
                let _ = fs::remove_dir_all(&preview_root);
                return Err(error);
            }
        };
        let generation = self.sidecar_generation().await?;
        let mut validated = Vec::with_capacity(prepared.candidates.len());
        for candidate in prepared.candidates {
            let metadata = match validate_with_sidecar(generation, &candidate.path).await {
                Ok(value) => value,
                Err(error) => {
                    let _ = fs::remove_dir_all(&preview_root);
                    return Err(error);
                }
            };
            validated.push(ValidatedCandidate {
                prepared: candidate,
                metadata,
            });
        }

        let expires_at = unix_now().saturating_add(PREVIEW_TTL.as_secs() as i64);
        let origin_dir = match &request.source {
            SkillInstallSource::LocalDirectory { path } => fs::canonicalize(path).ok(),
            _ => None,
        };
        let source_type = request.source.kind().to_string();
        let source_ref = request.source.reference().to_string();
        let installed = super::batch_tx::installed_index(&account.user_root);
        let source_trust = match request.source {
            SkillInstallSource::LocalDirectory { .. } | SkillInstallSource::LocalZip { .. } => {
                SkillSourceTrust::Local
            }
            _ => SkillSourceTrust::ThirdParty,
        };
        let candidates = validated
            .iter()
            .map(|candidate| {
                let existing = installed.get(&candidate.metadata.name);
                let all_files = &candidate.prepared.files;
                let (files, files_truncated) = preview_files(all_files, enterprise_sync);
                SkillInstallCandidate {
                    candidate_id: candidate.prepared.id.clone(),
                    relative_path: candidate.prepared.relative_path.clone(),
                    candidate_hash: candidate.prepared.candidate_hash.clone(),
                    metadata: candidate.metadata.clone(),
                    files,
                    risks: candidate.prepared.risks.clone(),
                    already_installed: existing.is_some(),
                    existing_bundle_id: existing.cloned().flatten(),
                    file_count: all_files.len() as u64,
                    total_bytes: all_files.iter().map(|file| file.size).sum(),
                    files_truncated,
                }
            })
            .collect();
        let result = SkillInstallPreviewResult {
            preview_token: token.clone(),
            expires_at,
            source_type: source_type.clone(),
            source_hash: prepared.source_hash.clone(),
            source_trust,
            install_root: account
                .skills_dir
                .join(USER_SKILLS_DIR)
                .to_string_lossy()
                .to_string(),
            candidates,
            risks: Vec::new(),
            publisher: None,
            signature: None,
        };
        let host_risk_codes = super::approval::frozen_risk_codes(&validated);
        self.previews.lock().await.insert(
            token,
            PreviewEntry {
                expires_at,
                preview_root,
                source_root: prepared.root,
                source_hash: prepared.source_hash,
                candidates: validated,
                enterprise_sync,
                origin_dir,
                source_type,
                source_ref,
                host_risk_codes,
            },
        );
        tracing::info!(
            code = "SKILL_INSTALL_PREVIEW_READY",
            source_type = result.source_type,
            candidate_count = result.candidates.len(),
            source_hash = hash_log_prefix(&result.source_hash),
            "Skill install preview prepared"
        );
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_files(count: usize) -> Vec<SkillInstallFile> {
        (0..count)
            .map(|index| SkillInstallFile {
                path: format!("f{index:05}.txt"),
                size: 1,
                sha256: "FAKE-1".to_string(),
            })
            .collect()
    }

    #[test]
    fn user_preview_lists_up_to_limit_without_truncation_flag() {
        let (files, truncated) = preview_files(&fake_files(PREVIEW_FILES_MAX), false);
        assert_eq!(files.len(), PREVIEW_FILES_MAX);
        assert!(!truncated);
    }

    #[test]
    fn user_preview_truncates_one_over_limit() {
        let (files, truncated) = preview_files(&fake_files(PREVIEW_FILES_MAX + 1), false);
        assert_eq!(files.len(), PREVIEW_FILES_MAX);
        assert!(truncated);
        assert_eq!(files[0].path, "f00000.txt");
    }

    #[test]
    fn enterprise_preview_is_not_truncated() {
        let all = fake_files(PREVIEW_FILES_MAX * 3);
        let (files, truncated) = preview_files(&all, true);
        assert_eq!(files.len(), all.len());
        assert!(!truncated);
    }
}
