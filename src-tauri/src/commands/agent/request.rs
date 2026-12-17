//! Typed request contracts and Sidecar payload assembly for Agent turns.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::storage::db::turn_interrupt::InterruptRecord;
use crate::team::runtime::TeamTurnContext;
use crate::thread_link::turn_context::ThreadLinkTurnContext;
#[cfg(test)]
use crate::thread_question::constants::QUESTION_PENDING_MAX;
use crate::thread_question::scope::QuestionScope;
use crate::thread_question::types::QuestionAnswerRef;

use super::constants::defaults;

// 子模块不写 #[path]：非 mod.rs 文件的子模块按 Rust 2018 规则解析到 request/ 下。
mod turn_context;
pub use turn_context::{
    FocusTerminalRef, FocusTurnRequest, OpenFileRequest, SidecarCacheAffinity, TeamTurnRequest,
    TodoSnapshotRequest,
};

mod capability_ref;
pub use capability_ref::CapabilityRefRequest;
mod power_pack_ref;
pub use power_pack_ref::PowerPackRefRequest;
mod mention_colleague;
pub use mention_colleague::MentionColleagueRequest;
mod plugin_chip;
pub use plugin_chip::PluginChipNote;

mod validation;
pub(crate) use validation::{require_real_model_key, MODEL_SELECTION_REQUIRED};

mod mode_signature;

mod system_origin;
pub use system_origin::SystemOrigin;

mod plugin_refs;
pub use plugin_refs::{PluginAgentOrigin, PluginBindingKind, PluginBindingRequest};

// 发往 sidecar 的请求体 `SidecarMessageRequest` 与 `sidecar_payload` 的组装。
mod sidecar_payload;
pub(crate) use sidecar_payload::enterprise_context_for;

#[derive(Clone, Debug, Deserialize, Serialize, Type)]
pub struct SkillRuntimeStateRequest {
    pub skill_name: String,
    pub fingerprint: String,
    #[serde(default)]
    pub loaded_section_ids: Vec<String>,
    #[serde(default)]
    pub last_used_at: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Type)]
pub struct SendMessageRequest {
    pub message: String,
    #[serde(default)]
    pub system_origin: Option<SystemOrigin>,
    #[serde(default)]
    pub resume: bool,
    #[serde(default)]
    pub harness_resume: bool,
    /// 用户主动压缩：不带本轮用户消息，只压缩上下文、不调主模型。与 sidecar `MessageRequest.compact_only` 同名。
    #[serde(default)]
    pub compact_only: bool,
    #[serde(default)]
    pub harness_plan_id: String,
    #[serde(default)]
    pub harness_revision: u64,
    pub thread_id: String,
    pub stream_id: String,
    #[serde(default)]
    pub quota_request_id: Option<String>,
    #[serde(default)]
    pub cache_epoch: Option<u64>,
    #[serde(default)]
    pub previous_structure_fingerprint: String,
    #[serde(default)]
    pub previous_scope_fingerprint: String,
    #[serde(default)]
    pub previous_model_config_fingerprint: String,
    #[serde(default)]
    pub mode_signature: String,
    #[serde(default)]
    pub mode_boundary: bool,
    #[serde(default)]
    pub history_boundary: bool,
    #[serde(default)]
    pub usage_segment_id: Option<String>,
    #[serde(default)]
    pub assistant_turn_id: Option<String>,
    #[serde(default)]
    pub history: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub model_key: Option<String>,
    #[serde(default)]
    pub explicit_skills: Option<Vec<String>>,
    #[serde(default)]
    pub explicit_capabilities: Option<Vec<CapabilityRefRequest>>,
    /// 本条消息召唤的功力包摘要（0.4.5）；成员已由前端展开进上面两项。
    #[serde(default)]
    pub explicit_packs: Option<Vec<PowerPackRefRequest>>,
    #[serde(default)]
    pub skill_runtime_state: Option<Vec<SkillRuntimeStateRequest>>,
    #[serde(default)]
    pub image_attachments: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub chat_mode: Option<String>,
    #[serde(default)]
    pub harness: Option<bool>,
    #[serde(default)]
    pub mention_users: Option<Vec<String>>,
    /// 输入框里带 uuid 的 @ 同事（同事整体方案接口 §4）；没有 uuid 的旧 chip 不在其中。
    /// 宿主整理后转给 sidecar 写 foot `mentioned_colleagues`；旧字段 `mention_users` 不再消费。
    #[serde(default)]
    pub mention_colleagues: Option<Vec<MentionColleagueRequest>>,
    #[serde(default)]
    pub plan_context: Option<serde_json::Value>,
    #[serde(default)]
    pub code_references: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub office_references: Option<Vec<serde_json::Value>>,
    /// 输入框里插件包裹的 ref 与说明（正文只留 `<plugin-chip:...>` 标记）；超限整条丢掉。
    #[serde(default)]
    pub plugin_chips: Option<Vec<PluginChipNote>>,
    #[serde(default)]
    pub enable_thinking: Option<bool>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub unattended: Option<bool>,
    #[serde(default)]
    pub unattended_profile: Option<String>,
    /// 定时轮对应的运行；只在 `system_origin = scheduled_task` 时允许且必须非空（宿主核对认领并转 running）。
    #[serde(default)]
    pub schedule_run_id: Option<String>,
    #[serde(default)]
    pub allowed_tools: Option<Vec<String>>,
    #[serde(default)]
    pub task_builder: Option<bool>,
    #[serde(default)]
    pub task_builder_context: Option<serde_json::Value>,
    #[serde(default)]
    pub task_builder_shell_policy: Option<String>,
    #[serde(default)]
    pub plugin_bindings: Option<Vec<PluginBindingRequest>>,
    /// 插件发起的一轮（Q459）；宿主核会话、覆盖后转给 sidecar，缺省时行为不变。
    #[serde(default)]
    pub plugin_origin: Option<PluginAgentOrigin>,
    /// 本轮要接入的无界面插件（常驻 + 当前对话已激活）。只能收窄 Host 签发的
    /// Activation，不能扩大；缺省时所有已启用插件照旧签发。有工作区的插件不受影响。
    #[serde(default)]
    pub activated_plugin_ids: Option<Vec<String>>,
    /// 由 Host 在发送前以当前用户配置覆盖；不信任前端同名字段。
    #[serde(default)]
    pub plugin_studio_enabled: Option<bool>,
    /// 当前对话窗口对「Agent 执行安全确认」的覆盖；缺省沿用全局设置。
    /// 只影响这一轮请求，不改全局配置。
    #[serde(default)]
    pub safety_confirmation: Option<bool>,
    /// 专注模式的轮次。带上即按专注处理（模式签名 `agent:focus`）。
    #[serde(default)]
    pub focus: Option<FocusTurnRequest>,
    /// 办公室对话的轮次（模式签名 `agent:team`）。团队快照由宿主按 thread 绑定读出。
    #[serde(default)]
    pub team: Option<TeamTurnRequest>,
    /// 当前待办清单（最近一次 `todo_update`），写成 head 的 `todos` 键；缺省 = 未上报。
    #[serde(default)]
    pub todos: Option<Vec<TodoSnapshotRequest>>,
    /// 用户在应用里打开的文件，写成 head 的 `opennow` 键；缺省 = 未上报。
    #[serde(default)]
    pub open_files: Option<Vec<OpenFileRequest>>,
    /// 本轮回传的问题引用；只在 `system_origin = question_answer` 时允许且必须非空。
    #[serde(default)]
    pub question_answers: Option<Vec<QuestionAnswerRef>>,
    /// 宿主按写盘记录（`recent_edits`）填入，不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) recent_edits: Option<Vec<String>>,
    /// 本次历史里最后一轮助手回复的 turn id。只有它就是上一轮被中断的那一轮时，
    /// 宿主才把中断记录随请求下发；重新生成、改写重发都不带那一轮，记录随之作废。
    #[serde(default)]
    pub history_tail_turn_id: Option<String>,
    /// 宿主按中断记录填入，不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) interrupt: Option<InterruptRecord>,
    /// 宿主读出的团队快照，不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) team_context: Option<TeamTurnContext>,
    /// 宿主按 CI/CD 对话绑定取的每轮 CI/CD 事实（方案 §13.2），不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) cicd_context: Option<serde_json::Value>,
    /// 宿主按 `thread_link` 查出的主从关系（方案 §6.2），不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) thread_links: Option<ThreadLinkTurnContext>,
    /// 宿主按 thread_link / peer 收件箱判定的 Agent 提问适用条件，不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) question_scope: Option<QuestionScope>,
    /// 宿主按分叉来源读出的缓存亲和身份，不接受前端传入。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) cache_affinity: Option<SidecarCacheAffinity>,
    /// 宿主本轮探测的能力（`host::capabilities`），不接受前端传入；没填时组装载荷现探一次。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) host_capabilities: Option<crate::host::capabilities::HostCapabilities>,
    /// 宿主按凭据会话判定的账号层能力（`enterprise_context`，Q-305），不接受前端传入；没填按可用。
    #[serde(skip)]
    #[specta(skip)]
    pub(crate) enterprise_context: Option<crate::host::capabilities::Avail>,
}

impl SendMessageRequest {
    /// 用户亲自发起的新一轮：不是系统唤醒 / 定时 / 无人值守，也不是续跑或只压缩。
    /// 推送被挤下线后据此重连（`sync::push::on_user_presence`）。
    pub(crate) fn is_user_turn(&self) -> bool {
        self.system_origin.is_none()
            && self.schedule_run_id.is_none()
            && self.unattended != Some(true)
            && !self.resume
            && !self.harness_resume
            && !self.compact_only
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod capability_tests;
#[cfg(test)]
mod host_capability_tests;
#[cfg(test)]
mod plugin_origin_tests;
#[cfg(test)]
mod question_answer_tests;
#[cfg(test)]
mod schedule_run_tests;
#[cfg(test)]
mod shell_policy_tests; // 非 mod.rs 文件的子模块按 Rust 2018 规则就解析到 request/ 下。
