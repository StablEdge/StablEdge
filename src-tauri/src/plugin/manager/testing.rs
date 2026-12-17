use super::*;

impl PluginManager {
    pub fn for_user(user_root: std::path::PathBuf, resource_dir: std::path::PathBuf) -> Self {
        Self::for_account_scope(
            Arc::new(crate::state::AccountScope::new(
                crate::state::AccountScopeSnapshot {
                    tenant_id: String::new(),
                    user_id: String::new(),
                    user_hash: String::new(),
                    user_root,
                    ..Default::default()
                },
            )),
            resource_dir,
        )
    }
}
