//! 随 Agent 轮次附带的上下文类型：分叉缓存亲和、办公室 / 专注模式设定、待办与打开文件快照。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 分叉对话借用父对话的 provider 缓存身份（DAB `cache_affinity`）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SidecarCacheAffinity {
    pub conversation_id: String,
    pub cache_epoch: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, Type)]
pub struct TeamTurnRequest {
    /// 用户 @ 了成员时，这一轮直接交给他们（成员的角色 id，按 @ 的先后）。
    #[serde(default)]
    pub direct_member_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
pub struct TodoSnapshotRequest {
    pub content: String,
    /// `pending` / `in_progress` / `completed`。
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
pub struct OpenFileRequest {
    pub path: String,
    /// 当前焦点文档。
    #[serde(default)]
    pub focused: bool,
}

/// 专注模式下这条对话的设定。
#[derive(Clone, Debug, Default, Serialize, Deserialize, Type)]
pub struct FocusTurnRequest {
    /// 用户为这条对话手写的 system prompt；可为空。
    #[serde(default)]
    pub system_prompt: String,
    /// 正在盯的应用内终端；agent 据此知道 shell_id 与能不能往里写。
    #[serde(default)]
    pub terminals: Vec<FocusTerminalRef>,
    /// 绑了远程投送：结论转到手机，高危确认等远端确认码。
    #[serde(default)]
    pub remote: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Type)]
pub struct FocusTerminalRef {
    pub shell_id: String,
    /// 给人看的名字（如 `prod-web-01 · SSH`）。
    pub label: String,
    /// 用户开了「允许执行」：宿主已把这个终端交给本对话写入。
    #[serde(default)]
    pub writable: bool,
}
