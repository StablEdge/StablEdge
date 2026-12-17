//! CI/CD 用例上下文与每轮对话上下文：`cicd` 命令、密钥变量与 `agent_send_message` 共用。
//!
//! 从 `commands/cicd.rs` 移出，那边的 Tauri command 只在 GUI 宿主编译，这里纯终端也要。

use crate::cicd::service::Ctx;
use crate::cicd::store::CicdStore;
use crate::forge::store::AccountStore;
use crate::state::AppState;

pub(crate) fn ctx(state: &AppState) -> Ctx {
    Ctx {
        accounts: AccountStore::keyring(
            &state.user_root(),
            state.user_hash(),
            &state.keyring.service_name,
        ),
        store: CicdStore::new(&state.user_root()),
    }
}

/// `agent_send_message` 用：CI/CD 对话的每轮上下文（方案 §13.2），其他对话为 `None`。
/// 另附本对话可用的密钥变量名（只有名字，不进缓存，每轮现取）。
pub(crate) async fn turn_context(state: &AppState, thread_id: &str) -> Option<serde_json::Value> {
    let mut value = crate::cicd::turn_context::for_thread(&ctx(state), thread_id).await?;
    if let Some(object) = value.as_object_mut() {
        let names = crate::commands::secret_env::available_names(state);
        object.insert("secretEnv".into(), serde_json::json!(names));
    }
    Some(value)
}
