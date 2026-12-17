use crate::channel::ChannelService;
use crate::security::UserConfig;
use std::path::Path;
use std::sync::Arc;

pub(super) fn build(
    resource_dir: &Path,
    account_scope: Arc<crate::state::AccountScope>,
    config: &UserConfig,
) -> Arc<ChannelService> {
    Arc::new(ChannelService::new(
        resource_dir.to_path_buf(),
        account_scope,
        config.channel_config.enabled,
    ))
}
