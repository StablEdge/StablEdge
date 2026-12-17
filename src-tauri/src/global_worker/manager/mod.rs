use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::{Mutex, RwLock};

use crate::plugin_worker::token::WorkerTokenBroker;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScope;

mod context_host_calls;
mod crash_revive;
mod extension_host_calls;
mod host_calls;
mod host_params;
mod invoke;
mod invoke_running;
mod kv_host_calls;
mod lifecycle;
mod preview_host_calls;
mod process;
mod rpc;
mod service_tier;
mod spawn;
mod store;

/// 入口按扩展名算脚本还是可执行文件，规则只有这一处；Linux 上安装时补执行位也按它判
/// （`security/worker_exec.rs`）。
#[cfg(target_os = "linux")]
pub(crate) use spawn::{is_executable_runtime, runtime_from_entrypoint};

#[cfg(test)]
use crate::global_worker::codes::PLUGIN_WORKER_HANDSHAKE_INVALID;
use process::WorkerProcess;
#[cfg(test)]
use rpc::validate_handshake;
#[cfg(test)]
use serde_json::json;

pub struct GlobalWorkerManager {
    account_scope: Arc<AccountScope>,
    resource_dir: PathBuf,
    processes: RwLock<HashMap<String, Arc<Mutex<WorkerProcess>>>>,
    crashes: Mutex<HashMap<String, Vec<std::time::Instant>>>,
    /// unrestricted 服务进程 → 已授权调用方（见 `service_tier.rs`）。
    service_owners: service_tier::ServiceOwners,
    tokens: Arc<WorkerTokenBroker>,
    keyring: Arc<ApiKeyStore>,
    oauth: Arc<crate::plugin::oauth::PluginOAuthBroker>,
    workspace: Arc<crate::plugin::workspace::PluginWorkspaceService>,
}

impl GlobalWorkerManager {
    pub fn new_scoped(
        account_scope: Arc<AccountScope>,
        resource_dir: PathBuf,
        tokens: Arc<WorkerTokenBroker>,
        keyring: Arc<ApiKeyStore>,
        oauth: Arc<crate::plugin::oauth::PluginOAuthBroker>,
        workspace: Arc<crate::plugin::workspace::PluginWorkspaceService>,
    ) -> Self {
        Self {
            account_scope,
            resource_dir,
            processes: RwLock::new(HashMap::new()),
            crashes: Mutex::new(HashMap::new()),
            service_owners: Default::default(),
            tokens,
            keyring,
            oauth,
            workspace,
        }
    }

    /// 插件界面会话服务；broker 的工作室预览分支用它按实例 id 取预览登记。
    pub(crate) fn workspace(&self) -> &crate::plugin::workspace::PluginWorkspaceService {
        &self.workspace
    }

    fn plugin_worker_data_dir(&self, plugin_id: &str) -> Result<PathBuf, String> {
        let user_root = self.account_scope.snapshot().user_root;
        let data_root = crate::security::UserConfig::load(&user_root)
            .plugin_data_path
            .unwrap_or_else(|| user_root.join(crate::state::paths::PLUGINDATA));
        crate::plugin::layout::ensure_plugin_data_layout(&data_root, plugin_id)
            .map(|root| root.join(crate::plugin::layout::DATA_DIR))
            .map_err(|error| format!("PLUGIN_DATA_LAYOUT_UNAVAILABLE:{error}"))
    }
}

#[cfg(test)]
#[path = "../manager_blob_tests.rs"]
mod blob_tests;
#[cfg(test)]
#[path = "../manager_net_tests.rs"]
mod net_tests;
#[cfg(test)]
mod policy_tests;
#[cfg(test)]
#[path = "../manager_tests.rs"]
mod tests;
