//! Storage 响应的宽松解析类型。前端对这些字段只做「是这个类型才用，否则当缺省」，
//! 这里同样处理：每个字段解析失败都退回缺省值，数组逐项解析、跳过坏项，不让整帧失败。

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

fn lenient<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned + Default,
{
    let value = Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

fn lenient_vec<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    let Value::Array(items) = Value::deserialize(deserializer)? else {
        return Ok(Vec::new());
    };
    Ok(items
        .into_iter()
        .filter_map(|item| serde_json::from_value(item).ok())
        .collect())
}

/// 对象的操作开关（只取用到的两个，其余忽略）。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct Capabilities {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) can_update: bool,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) can_delete: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct Creator {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) display_name: Option<String>,
}

/// 列表项与详情共用（Storage API §5.5 / §5.11）；写接口的返回也是这个形状，只是不带 capabilities。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct StorageObject {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) uuid: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) object_kind: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) is_dir: bool,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) size_bytes: u64,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) mime_type: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) updated_at: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) created_by: Creator,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) capabilities: Capabilities,
}

/// 知识库入口（§5.6）。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct FolderEntry {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) uuid: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) folder_code: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) folder_scope: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) sort_order: f64,
}

/// 分页响应。`total` 不是数字时为 `None`，由调用方按接口口径取缺省（对象列表 0，文档接口 `items.len()`）。
#[derive(Debug, Clone, Deserialize)]
#[serde(bound(deserialize = "T: DeserializeOwned"))]
pub(crate) struct Page<T> {
    #[serde(default = "Vec::new", deserialize_with = "lenient_vec")]
    pub(crate) items: Vec<T>,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) total: Option<u64>,
}

/// `op=tree` 的节点（§5.1）。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct TreeNode {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) object_uuid: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) is_dir: bool,
    #[serde(default = "Vec::new", deserialize_with = "lenient_vec")]
    pub(crate) children: Vec<TreeNode>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct TreeRoot {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) folder_uuid: Option<String>,
    #[serde(default = "Vec::new", deserialize_with = "lenient_vec")]
    pub(crate) children: Vec<TreeNode>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct KnowledgeTree {
    #[serde(default = "Vec::new", deserialize_with = "lenient_vec")]
    pub(crate) items: Vec<TreeRoot>,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) truncated: bool,
}

/// `op=list` 的文档项（只取索引状态）。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct DocumentItem {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) object_uuid: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) index_status: Option<String>,
}

/// `op=search` 命中；`highlight` 是服务端转义过的 HTML 片段。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct SearchHit {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) object_uuid: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) highlight: String,
}

/// `op=search_blocks` 命中。
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct BlockHit {
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) object_uuid: String,
    #[serde(default, deserialize_with = "lenient")]
    pub(crate) highlight: String,
    #[serde(default = "Vec::new", deserialize_with = "lenient_vec")]
    pub(crate) heading_path: Vec<String>,
}
