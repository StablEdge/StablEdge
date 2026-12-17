//! `/secure/memory/append` 与 `/secure/memory/duplicate`：写入前后的去重（Q-286）。
//!
//! 判定规则见 [`crate::recall::memory_dedup`]。弹卡前 sidecar 先调 `duplicate`：完全相同就不弹卡；
//! 写入时在单写队列里再判一次（弹卡后才写进来的同组成员也拦得住）。相近只附提示，照常写入。

use super::db::{run_memory_read, run_memory_write};
use super::*;
use crate::recall::memory_dedup::{
    find_duplicate, is_unchanged, norm_hash, DedupProbe, DuplicateMatch, MemoryDuplicate,
};

/// `kind` / `title` 保持请求原文参与审批哈希，缺省按空串计；落库前再解析。
#[derive(Deserialize)]
pub(crate) struct MemoryAppendRequest {
    scope: String,
    thread_id: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    title: Option<String>,
    text: String,
    #[serde(default)]
    tags: Vec<String>,
    approval: MemoryApproval,
}

/// `duplicate: true` 时没有写入，`entry` / `revision` 是已有的那条；`similar_to` 是相近但照写的提示。
#[derive(Serialize)]
pub(crate) struct MemoryAppendResponse {
    success: bool,
    entry: MemoryEntry,
    revision: i64,
    duplicate: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    duplicate_of: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    similar_to: Option<MemoryDuplicate>,
}

#[derive(Deserialize)]
pub(crate) struct MemoryDuplicateRequest {
    scope: String,
    thread_id: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    title: Option<String>,
    text: String,
}

/// `norm_hash` 与 `workspace_uuid`（project 范围时宿主解析出的工作区，user 为空）合起来是合卡键；
/// `duplicate` 为空表示没有完全相同或相近的条目。
#[derive(Serialize)]
pub(crate) struct MemoryDuplicateResponse {
    norm_hash: String,
    workspace_uuid: Option<String>,
    duplicate: Option<MemoryDuplicate>,
}

/// `POST /secure/memory/duplicate`：只读，借连接池执行，不进写入队列。
pub(crate) async fn memory_duplicate(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemoryDuplicateRequest>,
) -> Result<Json<MemoryDuplicateResponse>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let kind = parse_optional_kind(req.kind.as_deref())?.unwrap_or(MemoryKind::Experience);
    let scope = parse_scope(&req.scope)?;
    let project_uuid = memory_workspace_for_scope(&state, &req.scope, &req.thread_id).await?;
    run_memory_read(&state, move |conn| {
        let probe = DedupProbe {
            scope,
            workspace_uuid: project_uuid.as_deref(),
            kind,
            title: req.title.as_deref(),
            text: &req.text,
        };
        let duplicate = find_duplicate(conn, &probe).map_err(memory_error)?;
        Ok(Json(MemoryDuplicateResponse {
            norm_hash: norm_hash(kind, &req.text),
            workspace_uuid: project_uuid.clone(),
            duplicate,
        }))
    })
    .await
}

/// `POST /secure/memory/append`
pub(crate) async fn memory_append(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemoryAppendRequest>,
) -> Result<Json<MemoryAppendResponse>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    if req.text.trim().is_empty() {
        return Err(SecurityError::Validation(
            "memory append text must not be empty".into(),
        ));
    }
    validate_memory_approval(
        &req.approval,
        MemoryApprovalValidation {
            action: "append",
            thread_id: &req.thread_id,
            scope: &req.scope,
            memory_id: "",
            expected_revision: 0,
            kind: req.kind.as_deref().unwrap_or_default(),
            title: req.title.as_deref().unwrap_or_default(),
            text: &req.text,
            tags: &req.tags,
        },
    )?;
    let kind = parse_optional_kind(req.kind.as_deref())?.unwrap_or(MemoryKind::Experience);
    let scope = parse_scope(&req.scope)?;
    let project_uuid = memory_workspace_for_scope(&state, &req.scope, &req.thread_id).await?;
    run_memory_write(&state, move |conn| {
        let workspace = project_uuid.as_deref();
        let probe = DedupProbe {
            scope,
            workspace_uuid: workspace,
            kind,
            title: req.title.as_deref(),
            text: &req.text,
        };
        let found = find_duplicate(conn, &probe).map_err(memory_error)?;
        if let Some(existing) = found
            .as_ref()
            .filter(|hit| hit.match_kind == DuplicateMatch::Exact)
        {
            if let Some(entry) =
                crate::recall::memory::get(conn, &existing.id, workspace).map_err(memory_error)?
            {
                return Ok(Json(MemoryAppendResponse {
                    success: true,
                    entry,
                    revision: existing.revision,
                    duplicate: true,
                    duplicate_of: Some(existing.id.clone()),
                    similar_to: None,
                }));
            }
        }
        let entry = crate::recall::memory::append_approved(
            conn,
            scope,
            workspace,
            MemoryDraft {
                kind,
                title: req.title.as_deref(),
                text: &req.text,
                tags: &req.tags,
            },
            MemorySource::Agent,
            None,
            req.approval.audit_context(),
        )
        .map_err(memory_error)?;
        Ok(Json(MemoryAppendResponse {
            success: true,
            entry,
            revision: 1,
            duplicate: false,
            duplicate_of: None,
            similar_to: found.filter(|hit| hit.match_kind == DuplicateMatch::Near),
        }))
    })
    .await
}

/// update 的新内容与现状相同：不写、修订号不变，回现状并标 `unchanged`。修订号对不上也一样
/// （别的对话已经改成了这个内容），免得并发改同一条时后到的报冲突。
pub(super) fn unchanged_update(
    conn: &Connection,
    id: &str,
    workspace: Option<&str>,
    change: &MemoryChange<'_>,
) -> Result<Option<RevisionedMemoryEntry>, SecurityError> {
    let Some(entry) = crate::recall::memory::get(conn, id, workspace).map_err(memory_error)? else {
        return Ok(None);
    };
    if !is_unchanged(&entry, change) {
        return Ok(None);
    }
    Ok(
        memory_revision(conn, &entry.id, workspace)?.map(|revision| RevisionedMemoryEntry {
            entry,
            revision,
            unchanged: true,
        }),
    )
}
