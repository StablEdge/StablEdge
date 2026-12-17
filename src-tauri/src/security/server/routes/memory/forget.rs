//! `forget` 回执：带上被删条目的范围、种类与标题，对话里的记忆卡据此显示档位。

use crate::recall::generated_memory_contract::{MemoryEntry, MemoryKind, MemoryScope};
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct MemoryForgetResponse {
    success: bool,
    revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<ForgottenMemory>,
}

/// 只回档位与标题，不回正文：删掉的内容不再进模型上下文。
#[derive(Serialize)]
struct ForgottenMemory {
    id: String,
    scope: MemoryScope,
    kind: MemoryKind,
    title: String,
}

impl MemoryForgetResponse {
    pub(crate) fn applied(entry: MemoryEntry, revision: i64) -> Self {
        Self {
            success: true,
            revision,
            entry: Some(ForgottenMemory {
                id: entry.id,
                scope: entry.scope,
                kind: entry.kind,
                title: entry.title,
            }),
        }
    }

    pub(crate) fn not_found(revision: i64) -> Self {
        Self {
            success: false,
            revision,
            entry: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recall::generated_memory_contract::MemorySource;

    fn entry() -> MemoryEntry {
        MemoryEntry {
            schema_version: 2,
            id: "mem-1".into(),
            scope: MemoryScope::Project,
            kind: MemoryKind::Deep,
            workspace_uuid: Some("ws".into()),
            title: "标题".into(),
            text: "正文不应回传".into(),
            tags: vec![],
            source: MemorySource::Agent,
            source_ref: None,
            created_at: 1,
            updated_at: 2,
        }
    }

    #[test]
    fn applied_reports_tier_without_text() {
        let value = serde_json::to_value(MemoryForgetResponse::applied(entry(), 3)).unwrap();
        assert_eq!(value["success"], true);
        assert_eq!(value["entry"]["scope"], "project");
        assert_eq!(value["entry"]["kind"], "deep");
        assert_eq!(value["entry"]["title"], "标题");
        assert!(value["entry"].get("text").is_none());
    }

    #[test]
    fn not_found_omits_entry() {
        let value = serde_json::to_value(MemoryForgetResponse::not_found(1)).unwrap();
        assert_eq!(value["success"], false);
        assert!(value.get("entry").is_none());
    }
}
