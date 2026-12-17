//! 系统生成的轮次来源（闭集）。从 `request.rs` 拆出，那边已在行数上限附近。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 系统生成的轮次来源。与 sidecar `MessageRequest.system_origin` 同值：正文进 foot 的同名键、不作为 body，
/// 模型不会把它当成用户说的话。
#[derive(Clone, Copy, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SystemOrigin {
    /// 后台子代理结论在轮后唤醒新一轮。
    SubagentResults,
    /// 其他对话的 Agent 发来的消息（`crate::peer`）；正文是 Host 拼好的 `<peer-message>` 块。
    PeerMessage,
    /// 问题表回答回传（`crate::thread_question`）。与上两种不同：**有 body**（用户写的回答），
    /// 问题原文与出处随 `question_answers` 进 foot，只作数据。
    QuestionAnswer,
    /// 用户在对话里点了插件暂停卡片的「继续」（Q312 乙）；正文由宿主
    /// `plugin_control_resume` 用常量拼好（只嵌入清洗过的步号与动作名），没有用户 body。
    PluginResume,
    /// 对话定时到点（`crate::task_sched::thread`）：正文是登记时确认过的 prompt，前端投递器以
    /// 无人值守发出，且必须带 `schedule_run_id`（宿主据此核对认领、改用登记的权限档）；
    /// 不算用户发言。
    ScheduledTask,
}
