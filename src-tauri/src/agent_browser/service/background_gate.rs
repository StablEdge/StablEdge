//! 后台 agent 浏览器的停用门禁（从 `service/mod.rs` 拆出，路径经 `pub use` 不变）。
//!
//! 图形版：岛形态下用户可以把浏览器工具设成「只用我的浏览器」（`island_mode`），此时
//! 后台浏览器整体停用。纯终端宿主没有岛形态，也没有用户浏览器可改指，后台浏览器恒可用。

use super::SharedState;
use crate::agent_browser::AgentBrowserError;

/// 后台 agent 浏览器当前是否被用户停用（岛 + 「只用我的浏览器」，见
/// `island_mode`）。Gateway 据此把只读动作直接改指用户页面。
#[cfg(feature = "gui")]
pub async fn background_browser_disabled(state: &SharedState) -> bool {
    let user_root = state
        .read()
        .await
        .user_root()
        .map(std::path::Path::to_path_buf);
    crate::agent_browser::island_mode::background_disabled(user_root.as_deref())
}

/// 纯终端宿主没有岛形态：后台浏览器从不停用。
#[cfg(not(feature = "gui"))]
pub async fn background_browser_disabled(_state: &SharedState) -> bool {
    false
}

/// 停用后台浏览器时拒绝动作。
///
/// 门禁只放在 `open` 与 `resolve_target` 两处：其余动作都要先解析出一个 agent
/// 自有标签，因此天然被覆盖，不需要每个 handler 各写一遍。
#[cfg(feature = "gui")]
pub(super) async fn ensure_background_allowed(
    state: &SharedState,
) -> Result<(), AgentBrowserError> {
    if background_browser_disabled(state).await {
        return Err(AgentBrowserError::Unsupported(
            crate::agent_browser::island_mode::background_disabled_message(),
        ));
    }
    Ok(())
}

/// 纯终端宿主没有岛形态：门禁恒放行。
#[cfg(not(feature = "gui"))]
pub(super) async fn ensure_background_allowed(
    _state: &SharedState,
) -> Result<(), AgentBrowserError> {
    Ok(())
}
