//! `AiRuntimeRegistry` 的装配：构造 + 启动期孤儿回收。
//!
//! 与 [`super::plugin_workspace_init`] 同一用意：把"构造 + 紧随其后必须做的副作用"
//! 收在一处，让 `initialize.rs` 只剩装配顺序。

use std::path::Path;
use std::sync::Arc;

use crate::ai_runtime::AiRuntimeRegistry;
use crate::security::ApiKeyStore;

pub fn build(
    account_scope: Arc<crate::state::AccountScope>,
    resource_dir: &Path,
    keyring: &Arc<ApiKeyStore>,
) -> Arc<AiRuntimeRegistry> {
    let registry = AiRuntimeRegistry::new_scoped(account_scope, resource_dir, keyring.clone());
    // 上次退出可能留下了没跑完的安装 staging（可达 10 GB+）。这一步不需要任何插件
    // 声明：残留也可能属于已经被卸载的插件。
    registry.spawn_orphan_cleanup();
    registry
}
