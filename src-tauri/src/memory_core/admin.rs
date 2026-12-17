//! 长期记忆（user / project × deep / experience）的列出、新增、修改、删除。
//!
//! 写入不经过 agent 的审批卡片，审计来源记为设置页；更新与删除带期望修订号，
//! agent 同时改过则返回 `MEMORY_REVISION_CONFLICT`。写成后发 `settings_changed{section: "memory"}`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::recall::generated_memory_contract::{MemoryKind, MemoryScope};
use crate::recall::memory::{MemoryChange, MutationResult};
use crate::recall::memory_admin::{self, MemoryAdminEntry, MemoryListFilter, MemoryListPage};

use super::{fields, notify_settings_changed as changed, sections, SettingsInitiator};
use super::{with_db, MEMORY_NOT_FOUND, MEMORY_REVISION_CONFLICT};

/// 新增一条记忆；`scope = project` 时必须带 `workspace_uuid`。经验记忆不填标题时自动生成。
pub(crate) struct MemoryCreate {
    pub scope: MemoryScope,
    pub workspace_uuid: Option<String>,
    pub kind: MemoryKind,
    pub title: Option<String>,
    pub text: String,
    pub tags: Vec<String>,
}

/// 修改正文、标签、标题或种类（升级 / 降级）；`kind` / `title` 为空时沿用原值。
pub(crate) struct MemoryUpdate {
    pub id: String,
    pub workspace_uuid: Option<String>,
    pub expected_revision: i64,
    pub kind: Option<MemoryKind>,
    pub title: Option<String>,
    pub text: String,
    pub tags: Vec<String>,
}

/// 改 / 删的结果：没找到、修订号不符各回自己的代码。
pub(super) fn applied<T>(result: MutationResult<T>) -> CommandResult<(T, i64)> {
    match result {
        MutationResult::Applied { value, revision } => Ok((value, revision)),
        MutationResult::NotFound => Err(SerializableError::new(
            MEMORY_NOT_FOUND,
            "memory entry no longer exists",
        )),
        MutationResult::Conflict { actual_revision } => Err(SerializableError::new(
            MEMORY_REVISION_CONFLICT,
            format!("memory entry changed elsewhere (revision {actual_revision})"),
        )),
    }
}

fn notify(ctx: &HostContext, initiator: SettingsInitiator) {
    changed(ctx, sections::MEMORY, fields::MEMORY, initiator);
}

/// 分页列出记忆（账号级与各项目），附带当前修订号、全部标签与各范围深刻记忆用量。
pub(crate) async fn list(
    ctx: &HostContext,
    filter: MemoryListFilter,
) -> CommandResult<MemoryListPage> {
    with_db(ctx, true, move |conn| memory_admin::list(conn, &filter)).await
}

pub(crate) async fn create(
    ctx: &HostContext,
    input: MemoryCreate,
    initiator: SettingsInitiator,
) -> CommandResult<MemoryAdminEntry> {
    let created = with_db(ctx, true, move |conn| {
        memory_admin::create(
            conn,
            input.scope,
            input.workspace_uuid.as_deref(),
            input.kind,
            input.title.as_deref(),
            &input.text,
            &input.tags,
        )
    })
    .await?;
    notify(ctx, initiator);
    Ok(created)
}

/// 修订号不符时返回冲突。
pub(crate) async fn update(
    ctx: &HostContext,
    input: MemoryUpdate,
    initiator: SettingsInitiator,
) -> CommandResult<MemoryAdminEntry> {
    let result = with_db(ctx, true, move |conn| {
        memory_admin::update(
            conn,
            &input.id,
            input.workspace_uuid.as_deref(),
            input.expected_revision,
            MemoryChange {
                kind: input.kind,
                title: input.title.as_deref(),
                text: &input.text,
                tags: &input.tags,
            },
        )
    })
    .await?;
    let (entry, revision) = applied(result)?;
    notify(ctx, initiator);
    Ok(MemoryAdminEntry { entry, revision })
}

/// 删除一条记忆；修订号不符时返回冲突。
pub(crate) async fn delete(
    ctx: &HostContext,
    id: String,
    workspace_uuid: Option<String>,
    expected_revision: i64,
    initiator: SettingsInitiator,
) -> CommandResult<()> {
    let result = with_db(ctx, true, move |conn| {
        memory_admin::delete(conn, &id, workspace_uuid.as_deref(), expected_revision)
    })
    .await?;
    applied(result)?;
    notify(ctx, initiator);
    Ok(())
}
