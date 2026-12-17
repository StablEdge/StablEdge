//! 功力包的列表、保存（新建 / 更新）、置顶、删除、复制。
//!
//! 写命令都先过 `account_write_guard`（切账号期间不写）。保存整包覆盖、版本号加一；
//! 导入的包可以编辑和复制，但来源始终是 `imported`（召唤时不预先放行 allowed-tools）。
//! `is_private` 0.4.5 不读不写、恒为 false，留给 0.4.6 私有包。删除只删清单，不卸载任何能力。

use rusqlite::Connection;
use serde::Deserialize;
use specta::Type;
#[cfg(feature = "gui")]
use tauri::State;

use super::codes::POWER_PACK_NAME_TAKEN;
use super::rules::{normalize_header, normalize_members};
#[cfg(feature = "gui")]
use super::store::{new_pack_id, now_ms, require_pack};
use super::store::{store_failed, with_db};
use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use crate::storage::db::power_pack::{delete_pack, save_pack, set_pinned};
use crate::storage::db::power_pack::{
    list_packs, pack_id_named, PowerPack, PowerPackMember, PACK_SOURCE_USER,
};

/// 编辑弹窗交上来的整包；`pack_id` 为空是新建。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PowerPackDraft {
    #[serde(default)]
    pub pack_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub description: String,
    pub members: Vec<PowerPackMember>,
}

/// 新名字不能和别的包重名；`except` 是正在保存的包自己。
pub(super) fn ensure_name_free(
    conn: &Connection,
    name: &str,
    except: Option<&str>,
) -> CommandResult<()> {
    if pack_id_named(conn, name, except)
        .map_err(store_failed)?
        .is_some()
    {
        return Err(SerializableError::new(
            POWER_PACK_NAME_TAKEN,
            "another power pack already uses this name",
        ));
    }
    Ok(())
}

/// 草稿 + 已有的包（更新时）→ 要写入的整包。纯函数，便于测试。
pub(super) fn apply_draft(
    existing: Option<PowerPack>,
    draft: PowerPackDraft,
    now: i64,
    new_id: String,
) -> CommandResult<PowerPack> {
    let header = normalize_header(&draft.name, draft.icon.as_deref(), &draft.description)?;
    let members = normalize_members(draft.members)?;
    let Some(previous) = existing else {
        return Ok(PowerPack {
            pack_id: new_id,
            name: header.name,
            icon: header.icon,
            description: header.description,
            version: 1,
            source: PACK_SOURCE_USER.to_string(),
            source_ref: None,
            is_private: false,
            pinned: false,
            created_at: now,
            updated_at: now,
            members,
        });
    };
    Ok(PowerPack {
        name: header.name,
        icon: header.icon,
        description: header.description,
        version: previous.version.saturating_add(1),
        is_private: false,
        updated_at: now,
        members,
        ..previous
    })
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_list(state: State<'_, AppState>) -> CommandResult<Vec<PowerPack>> {
    power_pack_list_inner(&state).await
}

/// [`power_pack_list`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn power_pack_list_inner(state: &AppState) -> CommandResult<Vec<PowerPack>> {
    with_db(state, |conn| list_packs(conn).map_err(store_failed)).await
}

/// 新建或更新；返回落库后的整包。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_save(
    state: State<'_, AppState>,
    draft: PowerPackDraft,
    scope_token: AccountScopeToken,
) -> CommandResult<PowerPack> {
    let _scope_guard = account_write_guard(&state, &scope_token, "power_pack_save").await?;
    with_db(&state, move |conn| {
        let pack_id = draft.pack_id.clone().filter(|id| !id.trim().is_empty());
        let existing = match pack_id.as_deref() {
            Some(id) => Some(require_pack(conn, id)?),
            None => None,
        };
        let pack = apply_draft(existing, draft, now_ms(), new_pack_id())?;
        ensure_name_free(conn, &pack.name, Some(&pack.pack_id))?;
        save_pack(conn, &pack).map_err(store_failed)?;
        require_pack(conn, &pack.pack_id)
    })
    .await
}

/// 置顶 / 取消置顶：本机摆放偏好。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_set_pinned(
    state: State<'_, AppState>,
    pack_id: String,
    pinned: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<PowerPack> {
    let _scope_guard = account_write_guard(&state, &scope_token, "power_pack_set_pinned").await?;
    with_db(&state, move |conn| {
        require_pack(conn, &pack_id)?;
        set_pinned(conn, &pack_id, pinned).map_err(store_failed)?;
        require_pack(conn, &pack_id)
    })
    .await
}

/// 删包（连成员行）；返回是否删到。只删清单，不动任何能力。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_delete(
    state: State<'_, AppState>,
    pack_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _scope_guard = account_write_guard(&state, &scope_token, "power_pack_delete").await?;
    with_db(&state, move |conn| {
        delete_pack(conn, &pack_id).map_err(store_failed)
    })
    .await
}

/// 复制成新包，名字由前端给（按界面语言拼「副本」）。来源沿用原包：复制导入的包得到的仍是
/// 导入包，不会因为复制一次就拿到自建包的免确认。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_duplicate(
    state: State<'_, AppState>,
    pack_id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<PowerPack> {
    let _scope_guard = account_write_guard(&state, &scope_token, "power_pack_duplicate").await?;
    with_db(&state, move |conn| {
        let original = require_pack(conn, &pack_id)?;
        let header = normalize_header(&name, original.icon.as_deref(), &original.description)?;
        ensure_name_free(conn, &header.name, None)?;
        let now = now_ms();
        let copy = PowerPack {
            pack_id: new_pack_id(),
            name: header.name,
            version: 1,
            is_private: false,
            pinned: false,
            created_at: now,
            updated_at: now,
            ..original
        };
        save_pack(conn, &copy).map_err(store_failed)?;
        require_pack(conn, &copy.pack_id)
    })
    .await
}

#[cfg(test)]
#[path = "crud_tests.rs"]
mod tests;
