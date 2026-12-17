use super::*;

impl SkillInstallService {
    pub(super) async fn sidecar_generation(&self) -> Result<u64, SkillInstallError> {
        self.sidecar_generation
            .read()
            .await
            .as_ref()
            .copied()
            .ok_or(SkillInstallError::SidecarUnavailable)
    }

    pub(super) async fn reload_and_sync(
        &self,
        account: &AccountBinding,
    ) -> Result<u32, SkillInstallError> {
        let generation = self.sidecar_generation().await?;
        reload_sidecar_skills(generation)
            .await
            .map_err(|_| SkillInstallError::ReloadFailed)?;
        pull_sidecar_skills_to_db_strict(generation, &account.user_root)
            .await
            .map_err(|_| SkillInstallError::RegistrySyncFailed)
    }

    pub(super) fn account_snapshot(&self) -> AccountBinding {
        self.account
            .read()
            .expect("skill install account lock poisoned")
            .clone()
    }

    pub(super) fn active_account(&self) -> Result<AccountBinding, SkillInstallError> {
        let account = self.account_snapshot();
        account
            .active
            .then_some(account)
            .ok_or(SkillInstallError::ScopeUnavailable)
    }

    pub(super) async fn clear_sessions_locked(&self) {
        let previews = {
            let mut previews = self.previews.lock().await;
            previews.drain().map(|(_, entry)| entry).collect::<Vec<_>>()
        };
        for entry in previews {
            let _ = fs::remove_dir_all(entry.preview_root);
        }
        let staging_root = self.account_snapshot().staging_root;
        let _ = fs::remove_dir_all(staging_root);
    }

    pub(super) async fn prune_expired(&self) {
        let now = unix_now();
        let expired = {
            let mut previews = self.previews.lock().await;
            let tokens = previews
                .iter()
                .filter(|(_, entry)| entry.expires_at < now)
                .map(|(token, _)| token.to_string())
                .collect::<Vec<_>>();
            tokens
                .into_iter()
                .filter_map(|token| previews.remove(&token))
                .collect::<Vec<_>>()
        };
        for entry in expired {
            let _ = fs::remove_dir_all(entry.preview_root);
        }
    }
}
