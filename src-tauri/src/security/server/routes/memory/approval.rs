use super::constants::MEMORY_APPROVAL_INVALID;
use super::*;

pub(super) struct MemoryApprovalValidation<'a> {
    pub(super) action: &'a str,
    pub(super) thread_id: &'a str,
    pub(super) scope: &'a str,
    pub(super) memory_id: &'a str,
    pub(super) expected_revision: i64,
    pub(super) kind: &'a str,
    pub(super) title: &'a str,
    pub(super) text: &'a str,
    pub(super) tags: &'a [String],
}

pub(super) fn validate_memory_approval(
    approval: &MemoryApproval,
    validation: MemoryApprovalValidation<'_>,
) -> Result<(), SecurityError> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default();
    let expected_hash = memory_params_sha256(&validation);
    let valid_source = matches!(
        approval.decision_source.as_str(),
        "user" | "unattended:full"
    );
    if approval.receipt_id.trim().is_empty()
        || approval.tool_call_id.trim().is_empty()
        || !valid_source
        || approval.action != validation.action
        || approval.parent_thread_id != validation.thread_id
        || approval.params_sha256 != expected_hash
        || approval.policy_version != MEMORY_APPROVAL_POLICY_VERSION
        || approval.issued_at_ms > now
        || now - approval.issued_at_ms > MEMORY_APPROVAL_MAX_AGE_MS
    {
        return Err(SecurityError::Unauthorized(format!(
            "{MEMORY_APPROVAL_INVALID}: memory write requires a valid single-call approval receipt"
        )));
    }
    Ok(())
}

/// 与 Python `memory_params_sha256` 逐字节一致；向量见 `protocol/recall-v1/memory-approval-vectors.json`。
pub(super) fn memory_params_sha256(params: &MemoryApprovalValidation<'_>) -> String {
    let params = json!({
        "action": params.action,
        "expected_revision": params.expected_revision,
        "kind": params.kind,
        "memory_id": params.memory_id,
        "scope": params.scope,
        "tags": params.tags,
        "text": params.text,
        "title": params.title,
        "tool": "memory",
    });
    format!("{:x}", Sha256::digest(params.to_string().as_bytes()))
}

pub(super) fn memory_revision(
    conn: &Connection,
    id: &str,
    workspace_uuid: Option<&str>,
) -> Result<Option<i64>, SecurityError> {
    conn.query_row(
        "SELECT revision FROM memory_entry WHERE id=?1 AND deleted_at IS NULL AND \
         ((scope='user' AND workspace_uuid IS NULL) OR (scope='project' AND workspace_uuid=?2))",
        rusqlite::params![id, workspace_uuid],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| SecurityError::Validation(format!("read memory revision: {error}")))
}
