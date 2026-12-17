//! 写帧的 body 与成功回执（`docs/手机随行配对方案.md` §6.18，前端 `bridgeKbWrite.ts`）。
//! 字符串字段同只读帧用 [`text`]（不是字符串当 `""`）；要区分类型的字段保留原始 `Value`。

use super::frame::text;
use super::read_types::KbListItem;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// `deserialize_with`：字段出现就是 `Some`，`null` 也算（serde 默认把 `null` 当缺省）。
/// 用于「可以不给，给了就必须是字符串」的字段（前端 `markdown !== undefined`）。
fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

/// `kb.upload`：宿主已把手机的 `file_id` 换成收件箱文件 `file: {file_id, name, mime, size, path}`。
#[derive(Default, Deserialize)]
pub(crate) struct UploadFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) parent_uuid: String,
    #[serde(default)]
    pub(crate) file: Option<Value>,
}

/// `kb.folder.create`。
#[derive(Default, Deserialize)]
pub(crate) struct FolderCreateFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) parent_uuid: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) name: String,
}

/// `kb.rename`。
#[derive(Default, Deserialize)]
pub(crate) struct RenameFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) object_uuid: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) name: String,
}

/// `kb.delete`。
#[derive(Default, Deserialize)]
pub(crate) struct DeleteFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) object_uuid: String,
}

/// `kb.doc.save`：`markdown` 必须是字符串；`base_updated_at` 缺省、`null` 或字符串。
#[derive(Default, Deserialize)]
pub(crate) struct DocSaveFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) object_uuid: String,
    #[serde(default)]
    pub(crate) markdown: Option<Value>,
    #[serde(default)]
    pub(crate) base_updated_at: Option<Value>,
}

/// `kb.doc.create`：`markdown` 可以不给，给了（含 `null`）就必须是字符串。
#[derive(Default, Deserialize)]
pub(crate) struct DocCreateFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) parent_uuid: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "present")]
    pub(crate) markdown: Option<Value>,
}

/// `kb.textkb.create`。
#[derive(Default, Deserialize)]
pub(crate) struct TextKbCreateFrame {
    #[serde(default, deserialize_with = "text")]
    pub(crate) entry_uuid: String,
    #[serde(default, deserialize_with = "text")]
    pub(crate) name: String,
}

// ── 成功回执 ──

/// 上传、建目录、改名、新建文档：`{object}`，形状同 `kb.list` 的列表项。
#[derive(Debug, Serialize)]
pub(crate) struct KbWrittenBody {
    pub(crate) object: KbListItem,
}

/// `kb.doc.save`：新的 `updated_at`，没有时为 `null`。
#[derive(Debug, Serialize)]
pub(crate) struct KbSavedBody {
    pub(crate) updated_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct KbRef {
    pub(crate) uuid: String,
    pub(crate) name: String,
}

/// `kb.textkb.create`：`{kb: {uuid, name}}`。
#[derive(Debug, Serialize)]
pub(crate) struct KbTextKbCreatedBody {
    pub(crate) kb: KbRef,
}

/// `kb.delete`：空对象 `{}`（带花括号的空结构序列化成 `{}`，单元结构会成 `null`）。
#[derive(Debug, Serialize)]
pub(crate) struct KbEmptyBody {}
