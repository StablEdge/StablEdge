//! 输入框「/」召唤的功力包摘要：`SendMessageRequest.explicit_packs` 的元素。
//!
//! 前端发送时已把包的成员展开进 `explicit_skills` / `explicit_capabilities`（插件进本轮的
//! `activated_plugin_ids`）；这里只带包的身份、是否放行 Skill 的 allowed-tools、本包新增的
//! Skill 名与云端知识库文件夹。宿主原样透传，校验（条数、长度、未知字段）在 sidecar
//! `pack_contracts.py`。字段与前端 `power-pack/send/packWire.ts` 一致；改动时三端同步。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 包里的一个云端知识库文件夹：`id` 是 library UUID，`title` 只用于展示。
#[derive(Clone, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
pub struct PackKbFolderRequest {
    pub id: String,
    #[serde(default)]
    pub title: String,
}

/// 一个被召唤的包。`auto_approve` 为假（导入的包）时 `skills` 不预先放行 allowed-tools。
#[derive(Clone, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
pub struct PowerPackRefRequest {
    pub id: String,
    pub name: String,
    pub version: i64,
    #[serde(default)]
    pub auto_approve: bool,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub kb_folders: Vec<PackKbFolderRequest>,
}
