//! 模型配置的业务入口，图形版命令（[`super::commands`]）和终端桥（`tui_bridge/me_core.rs`）共用。
//!
//! 调用方先过各自的账号写保护（图形版 `account_write_guard`、终端 `manage::write_guard`），这里只做事：
//! Key 只写钥匙串（明文由调用方包在 `Zeroizing` 里交进来）、配置代调走同一份白名单（`config_proxy`）、
//! 来源信任表由宿主保管（`origins`）。终端不另开口子。

use std::path::PathBuf;

use zeroize::Zeroizing;

use super::channel::{ChannelError, ERR_NOT_READY};
use super::types::{CoreStatus, MeCoreConfigRequest, MeCoreConfigResponse, MeKeyOrigins};
use super::{config_proxy, keys, lifecycle, origins, status};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;

fn origins_store(state: &AppState) -> PathBuf {
    let scope = state.account_scope.snapshot();
    origins::store_path(&crate::storage::paths_ext::me_core_dir(&scope.user_root))
}

fn channel_error(error: ChannelError) -> SerializableError {
    if error.code == ERR_NOT_READY {
        SerializableError::unavailable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

/// 当前运行状态。
pub(crate) fn current_status() -> CoreStatus {
    status::current()
}

/// 「重试」：让 sidecar 里的组件重新初始化（`me.core.reinit`），不重启 sidecar。返回调用后的状态。
pub(crate) async fn restart() -> CommandResult<CoreStatus> {
    lifecycle::reinit().await;
    Ok(status::current())
}

/// 保存或更换一把模型 Key（只写钥匙串）。返回「是否已用上」，恒为 `true`。
pub(crate) async fn key_set(
    state: &AppState,
    provider: &str,
    slot: &str,
    secret: Zeroizing<String>,
) -> CommandResult<bool> {
    let scope = state.account_scope.snapshot();
    let store = origins_store(state);
    keys::set(&state.keyring, &scope, &store, provider, slot, secret).await
}

/// 删除一把模型 Key，连同它的来源信任地址。
pub(crate) fn key_delete(state: &AppState, provider: &str, slot: &str) -> CommandResult<()> {
    let scope = state.account_scope.snapshot();
    let store = origins_store(state);
    keys::delete(&state.keyring, &scope, &store, provider, slot)
}

/// 代调组件的配置接口（管道方法 `me.config.request`）；路径必须命中宿主白名单。
pub(crate) async fn config_request(
    state: &AppState,
    request: &MeCoreConfigRequest,
) -> CommandResult<MeCoreConfigResponse> {
    origins::before_config_request(
        &origins_store(state),
        &request.method,
        &request.path,
        request.body.as_ref(),
    );
    let response = config_proxy::forward(request, config_proxy::ui_locale())
        .await
        .map_err(channel_error)?;
    origins::after_config_write(
        &origins_store(state),
        &request.method,
        &request.path,
        request.body.as_ref(),
        response.status,
    );
    Ok(response)
}

/// 全部 Key 的信任地址。
pub(crate) fn origins_list(state: &AppState) -> CommandResult<Vec<MeKeyOrigins>> {
    origins::list(&origins_store(state))
}

/// 允许这把 Key 发往这些地址（1～20 个，幂等），返回它现在的全部信任地址。
pub(crate) fn origins_trust(
    state: &AppState,
    key_ref: &str,
    values: &[String],
) -> CommandResult<Vec<String>> {
    origins::trust(&origins_store(state), key_ref, values)
}

/// 撤销这把 Key 的这些地址，返回剩下的。
pub(crate) fn origins_untrust(
    state: &AppState,
    key_ref: &str,
    values: &[String],
) -> CommandResult<Vec<String>> {
    origins::untrust(&origins_store(state), key_ref, values)
}

/// 状态变化时多通知一处（终端桥的 `me_core_status` 推送用）；图形版窗口广播另由 `status::bind_app` 登记。
pub(crate) fn on_status_change(listener: impl Fn(&CoreStatus) + Send + Sync + 'static) {
    status::subscribe(Box::new(listener));
}
