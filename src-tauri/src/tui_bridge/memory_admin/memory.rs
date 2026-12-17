//! `memory.list / create / update / delete`：长期记忆，本体 `memory_core`（同图形版设置页）。

use serde_json::Value;

use super::{
    deleted, host, optional_enum, optional_u32, raw_str, ready, required_enum, required_i64,
    string_list,
};
use crate::memory_core::{self, MemoryCreate, MemoryUpdate, SettingsInitiator};
use crate::recall::memory_admin::MemoryListFilter;
use crate::tui_bridge::manage::{require_confirm, to_json, write_guard};
use crate::tui_bridge::protocol::{optional_str, required_str, BridgeError, BridgeResult};

/// 作用域检查里记的操作名（区别于图形版命令，便于日志里分清是谁写的）。
const OP_CREATE: &str = "tui_memory_create";
const OP_UPDATE: &str = "tui_memory_update";
const OP_DELETE: &str = "tui_memory_delete";
/// 参数名。
const PARAM_SCOPE: &str = "scope";
const PARAM_WORKSPACE: &str = "workspace_uuid";
const PARAM_KEYWORD: &str = "keyword";
const PARAM_TAG: &str = "tag";
const PARAM_OFFSET: &str = "offset";
const PARAM_LIMIT: &str = "limit";
const PARAM_KIND: &str = "kind";
const PARAM_TITLE: &str = "title";
const PARAM_TEXT: &str = "text";
const PARAM_TAGS: &str = "tags";
const PARAM_ID: &str = "id";
const PARAM_EXPECTED_REVISION: &str = "expected_revision";

fn owned(params: &Value, name: &str) -> Option<String> {
    optional_str(params, name).map(str::to_owned)
}

/// `memory.list` 的参数 → 服务层的筛选条件（不经 serde：线上参数是 snake_case，筛选条件是 camelCase）。
pub(super) fn list_filter(params: &Value) -> Result<MemoryListFilter, BridgeError> {
    Ok(MemoryListFilter {
        scope: optional_enum(params, PARAM_SCOPE)?,
        workspace_uuid: owned(params, PARAM_WORKSPACE),
        keyword: owned(params, PARAM_KEYWORD),
        tag: owned(params, PARAM_TAG),
        offset: optional_u32(params, PARAM_OFFSET)?,
        limit: optional_u32(params, PARAM_LIMIT)?,
    })
}

pub(super) async fn list(params: &Value) -> BridgeResult {
    let filter = list_filter(params)?;
    Ok(to_json(&memory_core::list(host()?, filter).await?))
}

pub(super) async fn create(params: &Value) -> BridgeResult {
    let input = MemoryCreate {
        scope: required_enum(params, PARAM_SCOPE)?,
        workspace_uuid: owned(params, PARAM_WORKSPACE),
        kind: required_enum(params, PARAM_KIND)?,
        title: owned(params, PARAM_TITLE),
        text: raw_str(params, PARAM_TEXT)?.to_owned(),
        tags: string_list(params, PARAM_TAGS, false)?,
    };
    let ctx = host()?;
    let _guard = write_guard(ready(ctx)?, OP_CREATE).await?;
    let created = memory_core::create(ctx, input, SettingsInitiator::Terminal).await?;
    Ok(to_json(&created))
}

pub(super) async fn update(params: &Value) -> BridgeResult {
    let input = MemoryUpdate {
        id: required_str(params, PARAM_ID)?.to_owned(),
        workspace_uuid: owned(params, PARAM_WORKSPACE),
        expected_revision: required_i64(params, PARAM_EXPECTED_REVISION)?,
        kind: optional_enum(params, PARAM_KIND)?,
        title: owned(params, PARAM_TITLE),
        text: raw_str(params, PARAM_TEXT)?.to_owned(),
        tags: string_list(params, PARAM_TAGS, true)?,
    };
    let ctx = host()?;
    let _guard = write_guard(ready(ctx)?, OP_UPDATE).await?;
    let updated = memory_core::update(ctx, input, SettingsInitiator::Terminal).await?;
    Ok(to_json(&updated))
}

pub(super) async fn delete(params: &Value) -> BridgeResult {
    let id = required_str(params, PARAM_ID)?.to_owned();
    let workspace_uuid = owned(params, PARAM_WORKSPACE);
    let expected_revision = required_i64(params, PARAM_EXPECTED_REVISION)?;
    require_confirm(params)?;
    let ctx = host()?;
    let _guard = write_guard(ready(ctx)?, OP_DELETE).await?;
    memory_core::delete(
        ctx,
        id.clone(),
        workspace_uuid,
        expected_revision,
        SettingsInitiator::Terminal,
    )
    .await?;
    Ok(deleted(&id))
}
