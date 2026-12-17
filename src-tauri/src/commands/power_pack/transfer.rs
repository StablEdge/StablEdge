//! 功力包导出与导入。
//!
//! - 导出 [`power_pack_export_build`]：返回 `stabledge.power-pack` v1 文本，由前端存文件或放进
//!   「发给同事」的消息正文。
//! - 导入 [`power_pack_import_preview`] 只解析、校验、算出落库时用的名字，不写库；
//!   [`power_pack_import_commit`] 重新解析同一段文本（不信任预览的回传），只写清单两张表，
//!   从不调用任何 `*_commit` 安装命令。本机缺哪些能力由前端对照自己的能力目录提示。

use rusqlite::Connection;
use serde::Serialize;
use specta::Type;
#[cfg(feature = "gui")]
use tauri::State;

use super::codes::{IMPORT_RENAME_MAX_SUFFIX, POWER_PACK_NAME_TAKEN};
use super::file_format::{build_file, parse_file};
use super::rules::import_name_candidate;
use super::store::{new_pack_id, now_ms, require_pack, store_failed, with_db};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::power_pack::{pack_id_named, save_pack, PowerPack};

/// 导入预览：解析后的包（`packId` 为空）与落库时实际用的名字（重名时自动加序号）。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PowerPackImportPreview {
    pub pack: PowerPack,
    pub final_name: String,
    pub renamed: bool,
}

/// 原名可用就用原名，否则依次试 `名字 (2)` …；都被占了报重名。
fn free_import_name(conn: &Connection, name: &str) -> CommandResult<String> {
    for n in 1..=IMPORT_RENAME_MAX_SUFFIX {
        let candidate = import_name_candidate(name, n);
        if pack_id_named(conn, &candidate, None)
            .map_err(store_failed)?
            .is_none()
        {
            return Ok(candidate);
        }
    }
    Err(SerializableError::new(
        POWER_PACK_NAME_TAKEN,
        "no free name left for the imported power pack",
    ))
}

fn preview(conn: &Connection, text: &str) -> CommandResult<PowerPackImportPreview> {
    let pack = parse_file(text)?;
    let final_name = free_import_name(conn, &pack.name)?;
    let renamed = final_name != pack.name;
    Ok(PowerPackImportPreview {
        pack,
        final_name,
        renamed,
    })
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_export_build(
    state: State<'_, AppState>,
    pack_id: String,
) -> CommandResult<String> {
    with_db(&state, move |conn| {
        let pack = require_pack(conn, &pack_id)?;
        build_file(&pack)
    })
    .await
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_import_preview(
    state: State<'_, AppState>,
    text: String,
) -> CommandResult<PowerPackImportPreview> {
    with_db(&state, move |conn| preview(conn, &text)).await
}

/// 落库并返回新包。来源记 `imported`，不会拿到自建包的免确认。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn power_pack_import_commit(
    state: State<'_, AppState>,
    text: String,
    scope_token: AccountScopeToken,
) -> CommandResult<PowerPack> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "power_pack_import_commit").await?;
    with_db(&state, move |conn| {
        let PowerPackImportPreview {
            pack, final_name, ..
        } = preview(conn, &text)?;
        let now = now_ms();
        let pack = PowerPack {
            pack_id: new_pack_id(),
            name: final_name,
            created_at: now,
            updated_at: now,
            ..pack
        };
        save_pack(conn, &pack).map_err(store_failed)?;
        require_pack(conn, &pack.pack_id)
    })
    .await
}

#[cfg(test)]
#[path = "transfer_tests.rs"]
mod tests;
