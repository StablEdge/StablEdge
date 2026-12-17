//! 发往 sidecar 的一轮请求体 `SidecarMessageRequest` 及其组装 `SendMessageRequest::sidecar_payload`
//! （自 `request.rs` 原样搬来）：宿主权威字段、默认值与各列表字段的整理都在这里汇总。

use serde::Serialize;

use crate::commands::agent::constants::defaults;
use crate::commands::error::SerializableError;
use crate::host::capabilities::{self, Avail, HostCapabilities};
use crate::storage::db::turn_interrupt::InterruptRecord;
use crate::team::runtime::TeamTurnContext;
use crate::thread_link::turn_context::ThreadLinkTurnContext;
use crate::thread_question::scope::QuestionScope;
use crate::thread_question::types::QuestionAnswerRef;

use super::{
    mention_colleague, plugin_chip, require_real_model_key, CapabilityRefRequest, FocusTurnRequest,
    MentionColleagueRequest, OpenFileRequest, PluginAgentOrigin, PluginBindingRequest,
    PluginChipNote, PowerPackRefRequest, SendMessageRequest, SidecarCacheAffinity,
    SkillRuntimeStateRequest, SystemOrigin, TodoSnapshotRequest,
};

#[derive(Debug, Serialize)]
pub struct SidecarMessageRequest {
    thread_id: String,
    stream_id: String,
    quota_request_id: String,
    cache_epoch: u64,
    previous_structure_fingerprint: String,
    previous_scope_fingerprint: String,
    previous_model_config_fingerprint: String,
    mode_signature: String,
    mode_boundary: bool,
    history_boundary: bool,
    usage_segment_id: Option<String>,
    assistant_turn_id: Option<String>,
    content: String,
    system_origin: Option<SystemOrigin>,
    resume: bool,
    harness_resume: bool,
    compact_only: bool,
    harness_plan_id: String,
    harness_revision: u64,
    history: Vec<serde_json::Value>,
    model_key: String,
    explicit_skills: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    explicit_capabilities: Vec<CapabilityRefRequest>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    explicit_packs: Vec<PowerPackRefRequest>,
    skill_runtime_state: Vec<SkillRuntimeStateRequest>,
    image_attachments: Vec<serde_json::Value>,
    chat_mode: String,
    harness: bool,
    mention_users: Vec<String>,
    /// 已去空、按 uuid 去重、最多 20 个；空表不下发。sidecar 在
    /// `api/agent/mentioned_colleagues.py` 写成 foot，名字按不可信文本处理。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    mention_colleagues: Vec<MentionColleagueRequest>,
    plan_context: serde_json::Value,
    code_references: Vec<serde_json::Value>,
    office_references: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    plugin_chips: Vec<PluginChipNote>,
    enable_thinking: bool,
    reasoning_effort: Option<String>,
    unattended: bool,
    unattended_profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    schedule_run_id: Option<String>,
    allowed_tools: Vec<String>,
    task_builder: bool,
    task_builder_context: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task_builder_shell_policy: Option<String>,
    plugin_bindings: Option<Vec<PluginBindingRequest>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plugin_origin: Option<PluginAgentOrigin>,
    /// 桌面会话能处理 `token_retract`；渠道 headless 轮次另行组装载荷，不带此字段。
    retractable_text: bool,
    plugin_studio_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    safety_confirmation: Option<bool>,
    focus: Option<FocusTurnRequest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    team: Option<TeamTurnContext>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cicd: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_links: Option<ThreadLinkTurnContext>,
    #[serde(skip_serializing_if = "Option::is_none")]
    question_scope: Option<QuestionScope>,
    #[serde(skip_serializing_if = "Option::is_none")]
    todos: Option<Vec<TodoSnapshotRequest>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    open_files: Option<Vec<OpenFileRequest>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    question_answers: Option<Vec<QuestionAnswerRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recent_edits: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interrupt: Option<InterruptRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_affinity: Option<SidecarCacheAffinity>,
    /// 宿主现在做得到哪些事；字段每次都下发，sidecar 据此隐藏宿主做不到的工具与动作。
    host_capabilities: SidecarCapabilities,
}

/// 发给 sidecar 的能力快照：机器层四项（[`HostCapabilities`]，终端桥 `runtime_caps` 同形状）平铺，
/// 再加账号层一项。账号层不进 `HostCapabilities`：它跟登录走、不跟机器走，终端客户端看 `principal_kind`。
#[derive(Debug, Serialize)]
pub struct SidecarCapabilities {
    #[serde(flatten)]
    host: HostCapabilities,
    /// 企业专属工具（同事转发）用不用得了：个人身份为 `unavailable`，见 [`enterprise_context_for`]。
    enterprise_context: Avail,
}

/// 账号层能力：有会话且没有企业（个人身份，同 `auth.status` 的 `principal_kind` 口径）就不可用。
/// 没有会话按可用：不改变未登录时的工具面，宿主各处闸门照旧拦。
/// `company_uuid` 是凭据快照里的企业（`None` = 没有会话）。
pub(crate) fn enterprise_context_for(company_uuid: Option<&str>) -> Avail {
    match company_uuid {
        Some("") => Avail::Unavailable,
        _ => Avail::Available,
    }
}

impl SendMessageRequest {
    pub fn sidecar_payload(
        &self,
        quota_request_id: String,
    ) -> Result<SidecarMessageRequest, SerializableError> {
        let model_key = require_real_model_key(self.model_key.as_deref())?.to_owned();
        let question_answers = self.checked_question_answers()?;
        let schedule_run_id = self.checked_schedule_run_id()?;
        Ok(SidecarMessageRequest {
            thread_id: self.thread_id.clone(),
            stream_id: self.stream_id.clone(),
            quota_request_id,
            cache_epoch: self.cache_epoch.unwrap_or(1).max(1),
            previous_structure_fingerprint: self.previous_structure_fingerprint.clone(),
            previous_scope_fingerprint: self.previous_scope_fingerprint.clone(),
            previous_model_config_fingerprint: self.previous_model_config_fingerprint.clone(),
            mode_signature: self.mode_signature.clone(),
            mode_boundary: self.mode_boundary,
            history_boundary: self.history_boundary,
            usage_segment_id: self.usage_segment_id.clone(),
            assistant_turn_id: self.assistant_turn_id.clone(),
            content: self.message.clone(),
            system_origin: self.system_origin,
            resume: self.resume,
            harness_resume: self.harness_resume,
            compact_only: self.compact_only,
            harness_plan_id: self.harness_plan_id.clone(),
            harness_revision: self.harness_revision,
            history: self.history.clone().unwrap_or_default(),
            model_key,
            explicit_skills: self.explicit_skills.clone().unwrap_or_default(),
            explicit_capabilities: self.explicit_capabilities.clone().unwrap_or_default(),
            explicit_packs: self.explicit_packs.clone().unwrap_or_default(),
            skill_runtime_state: self.skill_runtime_state.clone().unwrap_or_default(),
            image_attachments: self.image_attachments.clone().unwrap_or_default(),
            chat_mode: self
                .chat_mode
                .clone()
                .unwrap_or_else(|| defaults::DEFAULT_CHAT_MODE.to_string()),
            harness: self.harness.unwrap_or(false),
            mention_users: self.mention_users.clone().unwrap_or_default(),
            mention_colleagues: mention_colleague::sanitize(self.mention_colleagues.as_deref()),
            plan_context: self.plan_context.clone().unwrap_or(serde_json::Value::Null),
            code_references: self.code_references.clone().unwrap_or_default(),
            office_references: self.office_references.clone().unwrap_or_default(),
            plugin_chips: plugin_chip::sanitize(self.plugin_chips.as_deref()),
            enable_thinking: self.enable_thinking.unwrap_or(true),
            reasoning_effort: self.reasoning_effort.clone(),
            unattended: self.unattended.unwrap_or(false),
            unattended_profile: self.unattended_profile.clone(),
            schedule_run_id,
            allowed_tools: self.allowed_tools.clone().unwrap_or_default(),
            task_builder: self.task_builder.unwrap_or(false),
            task_builder_context: self.task_builder_context.clone(),
            task_builder_shell_policy: self.task_builder_shell_policy.clone(),
            plugin_bindings: self.plugin_bindings.clone(),
            plugin_origin: self.plugin_origin.clone(),
            retractable_text: true,
            plugin_studio_enabled: self.plugin_studio_enabled.unwrap_or(false),
            safety_confirmation: self.safety_confirmation,
            focus: self.focus.clone(),
            team: self.team_context.clone(),
            cicd: self.cicd_context.clone(),
            thread_links: self.thread_links.clone(),
            question_scope: self.question_scope.clone(),
            todos: self.todos.clone(),
            open_files: self.open_files.clone(),
            question_answers,
            recent_edits: self.recent_edits.clone(),
            interrupt: self.interrupt.clone(),
            cache_affinity: self.cache_affinity.clone(),
            // 正常由 `stream_turn` 在阻塞线程池里探好；别的入口没填时在这里现探（枚举显示器 / 连 socket，很快）。
            host_capabilities: SidecarCapabilities {
                host: self.host_capabilities.unwrap_or_else(capabilities::current),
                enterprise_context: self.enterprise_context.unwrap_or(Avail::Available),
            },
        })
    }
}
