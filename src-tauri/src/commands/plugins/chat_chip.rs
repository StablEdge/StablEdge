//! 对话包裹的两条命令（草案 uiux-1125/plugin-chip §2）。业务规则在 `plugin::chat_chip`，这里只做
//! 取记录、作用域守卫和把包内文件复制进对话附件目录。
//!
//! - `plugin_chat_chip_resolve`：校验插件已启用、chip 已声明、overrides 合规，核对包内附件后按
//!   `chat_attachment_copy_local` 同一套实现复制到该对话的 `in/`（草稿 `threadId=""` 落
//!   `conversations/in/`，与用户自己加附件相同），并记一次插件使用（静态 insert 卡、桥方法、
//!   拖拽都只走这里）。
//! - `plugin_chat_chip_list`：已启用插件声明的全部包裹。

use std::path::Path;

#[cfg(feature = "gui")]
use tauri::State;

use super::registry_error;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::attachment_guard::validate_attachment_thread_id;
use crate::commands::file_manager::chat_attachment::copy_local_into;
use crate::plugin::chat_chip::attach::{verify_chip_files, VerifiedChipFile};
use crate::plugin::chat_chip::package::chip_icon_data_url;
use crate::plugin::chat_chip::request::validate_overrides;
use crate::plugin::chat_chip::resolve::{chip_decl, chip_files, declared_chips, resolved_chip};
use crate::plugin::chat_chip::view::{
    PluginChatChip, PluginChatChipAttachment, PluginChatChipDecl, PluginChatChipOverrides,
};
use crate::plugin::codes::{
    PLUGIN_CHAT_CHIP_NOT_DECLARED, PLUGIN_CHAT_CHIP_PLUGIN_DISABLED, PLUGIN_INVALID_REQUEST,
    PLUGIN_RUNTIME_FAILED,
};
use crate::plugin::starter::request::valid_locale;
use crate::plugin::starter::usage::touch;
use crate::state::{AccountScopeToken, AppState};

const RESOLVE_OP: &str = "plugin_chat_chip_resolve";
const ENABLED: &str = "enabled";

fn chip_error(code: &str, message: &str) -> SerializableError {
    SerializableError::new(code, message)
}

fn require_locale(locale: &str) -> CommandResult<()> {
    if valid_locale(locale) {
        Ok(())
    } else {
        Err(chip_error(PLUGIN_INVALID_REQUEST, "locale is invalid"))
    }
}

/// 把已核对的包内文件逐个复制进 `{thread_id}/in/`。中途失败时已复制的几份留在附件目录里
/// （与用户连加几个文件中途失败相同，不回滚）。
pub(crate) fn copy_chip_files(
    conversations_dir: &Path,
    thread_id: &str,
    files: &[VerifiedChipFile],
) -> CommandResult<Vec<PluginChatChipAttachment>> {
    files
        .iter()
        .map(|file| {
            let record = copy_local_into(
                conversations_dir,
                file.source.to_string_lossy().into_owned(),
                file.name.clone(),
                thread_id.to_owned(),
            )?;
            Ok(PluginChatChipAttachment {
                id: record.id,
                name: file.name.clone(),
                size: file.size,
                stored_path: record.stored_path,
                thumbnail_data_url: Some(record.thumbnail_data_url).filter(|url| !url.is_empty()),
            })
        })
        .collect()
}

/// 解析一个包裹并把它带的包内文件复制进对话附件目录，返回可直接放进输入框的包裹。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_chat_chip_resolve(
    state: State<'_, AppState>,
    plugin_id: String,
    chip_id: String,
    thread_id: String,
    overrides: Option<PluginChatChipOverrides>,
    locale: String,
    scope_token: AccountScopeToken,
) -> CommandResult<PluginChatChip> {
    require_locale(&locale)?;
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .map_err(registry_error)?
        .ok_or_else(|| chip_error(PLUGIN_CHAT_CHIP_NOT_DECLARED, "plugin is not installed"))?;
    if record.status != ENABLED {
        return Err(chip_error(
            PLUGIN_CHAT_CHIP_PLUGIN_DISABLED,
            "plugin is not enabled",
        ));
    }
    let chip = record
        .manifest
        .contributions
        .as_ref()
        .and_then(|contributions| contributions.chat_chip(&chip_id))
        .cloned()
        .ok_or_else(|| chip_error(PLUGIN_CHAT_CHIP_NOT_DECLARED, "chat chip is not declared"))?;
    let overrides = overrides.unwrap_or_default();
    validate_overrides(&overrides, &record.manifest.files)?;
    validate_attachment_thread_id(RESOLVE_OP, &thread_id)?;

    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, RESOLVE_OP).await?;
    let (plugin_root, conversations_dir) = (state.plugin_dir(), state.conversations_dir());
    // 哈希核对（最多 64MB）、复制与缩略图都是同步 IO / CPU，不占 async worker。
    let (record, chip, overrides, plugin_root, icon, attachments) =
        crate::runtime::spawn_blocking(move || {
            let files = chip_files(&chip, &overrides).to_vec();
            let verified = verify_chip_files(&record, &plugin_root, &files)?;
            let attachments = copy_chip_files(&conversations_dir, &thread_id, &verified)?;
            let icon = chip_icon_data_url(&record, &plugin_root, &chip);
            CommandResult::Ok((record, chip, overrides, plugin_root, icon, attachments))
        })
        .await
        .map_err(|error| SerializableError::internal(PLUGIN_RUNTIME_FAILED, error))??;
    touch(
        &plugin_root,
        &record.plugin_id,
        chrono::Utc::now().timestamp_millis(),
    );
    Ok(resolved_chip(
        &record,
        &locale,
        &chip,
        &overrides,
        icon,
        attachments,
    ))
}

/// 已启用插件声明的全部包裹（插件按注册表顺序、包裹按清单顺序）。停用、卸载的插件不出现，
/// 前端据此画失效态。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_chat_chip_list(
    state: State<'_, AppState>,
    locale: String,
) -> CommandResult<Vec<PluginChatChipDecl>> {
    require_locale(&locale)?;
    let records = state
        .plugin_manager
        .registry()
        .list()
        .map_err(registry_error)?;
    let plugin_root = state.plugin_dir();
    Ok(records
        .iter()
        .filter(|record| record.status == ENABLED)
        .flat_map(|record| {
            declared_chips(&record.manifest).iter().map(|chip| {
                let icon = chip_icon_data_url(record, &plugin_root, chip);
                chip_decl(record, &locale, chip, icon)
            })
        })
        .collect())
}

#[cfg(test)]
#[path = "chat_chip_tests.rs"]
mod tests;
