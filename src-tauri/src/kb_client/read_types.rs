//! 只读帧的成功回执 body。字段名与顺序和前端 `bridgeKb.ts` 一致；`null` 照样下发，不省略。

use super::wire::StorageObject;
use serde::Serialize;

#[derive(Debug, Serialize)]
pub(crate) struct KbEntry {
    pub(crate) uuid: String,
    pub(crate) name: String,
    pub(crate) folder_code: String,
    pub(crate) folder_scope: String,
    pub(crate) item_count: Option<usize>,
    pub(crate) textkb_count: Option<usize>,
    pub(crate) count_truncated: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbEntriesBody {
    pub(crate) entries: Vec<KbEntry>,
}

/// 云盘列表项；写帧回执里的 `object` 也用这个形状。
#[derive(Debug, Serialize)]
pub(crate) struct KbListItem {
    pub(crate) uuid: String,
    pub(crate) name: String,
    pub(crate) object_kind: String,
    pub(crate) is_dir: bool,
    pub(crate) size_bytes: u64,
    pub(crate) mime_type: Option<String>,
    pub(crate) updated_at: Option<String>,
    pub(crate) created_by_name: Option<String>,
    pub(crate) can_write: bool,
    pub(crate) can_delete: bool,
}

/// `kb.list` / `kb.find`。
#[derive(Debug, Serialize)]
pub(crate) struct KbListBody {
    pub(crate) items: Vec<KbListItem>,
    pub(crate) total: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbTextKb {
    pub(crate) uuid: String,
    pub(crate) name: String,
    /// 文件与文档数（任意深度，空目录不算）；树里没有这个库时为 `null`。
    pub(crate) doc_count: Option<usize>,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbTextKbBody {
    pub(crate) container_uuid: Option<String>,
    pub(crate) kbs: Vec<KbTextKb>,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbDocItem {
    pub(crate) uuid: String,
    pub(crate) name: String,
    pub(crate) object_kind: String,
    pub(crate) size_bytes: u64,
    pub(crate) updated_at: Option<String>,
    pub(crate) index_status: Option<String>,
    pub(crate) can_write: bool,
    pub(crate) can_delete: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbDocsBody {
    pub(crate) items: Vec<KbDocItem>,
    pub(crate) total: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbDocBody {
    pub(crate) name: String,
    pub(crate) updated_at: Option<String>,
    pub(crate) can_write: bool,
    pub(crate) markdown: String,
    pub(crate) offset: u64,
    pub(crate) next_offset: Option<u64>,
    pub(crate) total_chars: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbSearchHit {
    pub(crate) object_uuid: String,
    pub(crate) doc_name: String,
    pub(crate) kb_uuid: String,
    pub(crate) kb_name: String,
    pub(crate) path: String,
    pub(crate) snippet: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbSearchBody {
    pub(crate) items: Vec<KbSearchHit>,
    pub(crate) has_more: bool,
}

/// 前端 `listItem`：写接口不带 capabilities 时两个开关为 false。
pub(crate) fn list_item(object: StorageObject) -> KbListItem {
    KbListItem {
        uuid: object.uuid,
        name: object.name,
        object_kind: object.object_kind,
        is_dir: object.is_dir,
        size_bytes: object.size_bytes,
        mime_type: object.mime_type,
        updated_at: object.updated_at,
        created_by_name: object.created_by.display_name,
        can_write: object.capabilities.can_update,
        can_delete: object.capabilities.can_delete,
    }
}
