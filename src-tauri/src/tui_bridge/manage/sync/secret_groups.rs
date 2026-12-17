//! 密钥变量命名分组（Q-84）：`secret_env.group.*`。调 [`crate::commands::secret_env_group_core`]。
//!
//! 只改组表，不碰变量值；列表只回名字、说明、分组和是否已存值，不带值。

use serde_json::{json, Value};

use super::common::{host_error, names, require_confirm, scope_token, string_list, text_keys};
use crate::commands::error::SerializableError;
use crate::commands::secret_env_group_core as core;
use crate::security::secret_env::codes::SECRET_ENV_GROUP_NOT_FOUND;
use crate::security::secret_env::SecretEnvEntry;
use crate::state::AppState;
use crate::tui_bridge::protocol::sync::methods;
use crate::tui_bridge::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::SECRET_GROUP_LIST => list(state),
        methods::SECRET_GROUP_RENAME => rename(state, params).await,
        methods::SECRET_GROUP_MOVE => move_to(state, params).await,
        methods::SECRET_GROUP_DISSOLVE => dissolve(state, params).await,
        other => Err(super::super::unsupported(other)),
    }
}

/// 列表视图：只列这几个字段（时间戳等不给终端）。
pub(super) fn view(entries: &[SecretEnvEntry]) -> Value {
    let rows: Vec<Value> = entries
        .iter()
        .map(|entry| {
            json!({
                "name": entry.name,
                "description": entry.description,
                "group": entry.group,
                "group_id": entry.group_id,
                "available": entry.available,
                "source": entry.source,
            })
        })
        .collect();
    json!({ names::ITEMS: rows })
}

/// 按 id 移动的服务层错误：组不存在换成带语言键的同码错误，其余原样透传。
pub(super) fn move_by_id_error(error: SerializableError) -> BridgeError {
    if error.code == SECRET_ENV_GROUP_NOT_FOUND {
        localized(SECRET_ENV_GROUP_NOT_FOUND, text_keys::GROUP_NOT_FOUND, &[])
    } else {
        host_error(error)
    }
}

fn list(state: &AppState) -> BridgeResult {
    let entries = core::list(state).map_err(host_error)?;
    Ok(view(&entries))
}

async fn rename(state: &AppState, params: &Value) -> BridgeResult {
    let group_id = required_str(params, names::GROUP_ID)?;
    let name = required_str(params, names::NAME)?;
    let token = scope_token(state)?;
    let entries = core::rename(state, &token, group_id, name)
        .await
        .map_err(host_error)?;
    Ok(view(&entries))
}

/// `group_id` 优先（按 id 移进已有的组，查组与移动在服务层同一事务里）；只给 `group`
/// 按名字找、没有就新建；都不给移到未分组。
async fn move_to(state: &AppState, params: &Value) -> BridgeResult {
    let names_list = string_list(params, names::NAMES)?;
    let token = scope_token(state)?;
    let entries = match optional_str(params, names::GROUP_ID) {
        Some(group_id) => core::move_to_group_id(state, &token, &names_list, group_id)
            .await
            .map_err(move_by_id_error)?,
        None => core::move_to(
            state,
            &token,
            &names_list,
            optional_str(params, names::GROUP),
        )
        .await
        .map_err(host_error)?,
    };
    Ok(view(&entries))
}

async fn dissolve(state: &AppState, params: &Value) -> BridgeResult {
    let group_id = required_str(params, names::GROUP_ID)?;
    require_confirm(params)?;
    let token = scope_token(state)?;
    let entries = core::dissolve(state, &token, group_id)
        .await
        .map_err(host_error)?;
    Ok(view(&entries))
}
