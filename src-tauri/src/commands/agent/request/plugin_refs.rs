//! 发送请求里与插件有关的引用：Surface / Activation 绑定（从 `request.rs` 原样搬来），以及
//! 插件来源 `plugin_origin`（Q459 契约 §6）和这一轮够不够格的判定。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::mode_signature::MODE_SIGNATURE_AGENT_LITE;
use super::{CapabilityRefRequest, SendMessageRequest};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PluginBindingKind {
    #[default]
    Surface,
    Activation,
}

#[derive(Clone, Debug, Deserialize, Serialize, Type)]
pub struct PluginBindingRequest {
    #[serde(default)]
    pub kind: PluginBindingKind,
    pub instance_id: String,
    pub plugin_id: String,
    pub plugin_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_version: Option<u64>,
    pub skill_name: String,
}

/// 插件发起的一轮。宿主按 `instance_id` 查界面会话，用会话的值覆盖 `plugin_id`、
/// `surface_kind` 后原样转给 sidecar。`surface_kind` 的 workspace / page 是前端报的，宿主
/// 核不了，只作审计标注，不参与任何放行判断。
#[derive(Clone, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
pub struct PluginAgentOrigin {
    pub plugin_id: String,
    pub instance_id: String,
    pub run_id: String,
    pub surface_kind: String,
}

/// 插件来源只能是 Agent Lite：sidecar 要求 `chat_mode == "agent"`；不带时 sidecar 也按它处理。
const LITE_CHAT_MODE: &str = "agent";

/// 让插件来源的一轮不合格的字段（宿主请求结构里的名字）。拒绝时只写进宿主告警日志
/// （`plugin_agent_run_ineligible`），不回给插件、不进审计行。
pub(crate) mod ineligible {
    pub const SYSTEM_ORIGIN: &str = "system_origin";
    pub const UNATTENDED: &str = "unattended";
    pub const PLAN_CONTEXT: &str = "plan_context";
    pub const UNATTENDED_PROFILE: &str = "unattended_profile";
    pub const ALLOWED_TOOLS: &str = "allowed_tools";
    pub const SCHEDULE_RUN_ID: &str = "schedule_run_id";
    pub const TEAM: &str = "team";
    pub const RESUME: &str = "resume";
    pub const HARNESS_RESUME: &str = "harness_resume";
    pub const COMPACT_ONLY: &str = "compact_only";
    pub const TASK_BUILDER: &str = "task_builder";
    pub const FOCUS: &str = "focus";
    pub const HARNESS: &str = "harness";
    pub const CHAT_MODE: &str = "chat_mode";
    pub const MODE_SIGNATURE: &str = "mode_signature";
}

/// 审计里 `summon` 列的内容：只有名称清单，不含正文。
#[derive(Serialize)]
struct SummonNames<'a> {
    skills: &'a [String],
    capabilities: &'a [CapabilityRefRequest],
}

impl SendMessageRequest {
    /// 带 `plugin_origin` 时不合格的第一个字段；`None` 表示是一轮普通的 Agent Lite。
    ///
    /// 契约 §6 及 11-13 补充：`system_origin`（插件内容会被当成系统消息）和 `unattended`
    /// （等于插件代批）排最前。`plan_context` 会被 sidecar 当成用户已确认的方案、跳过入口闸，
    /// 等于插件替用户确认方案，只要有值且不是 JSON null 就拒（与 sidecar 口径一致）；`unattended_profile`、`allowed_tools`、`schedule_run_id` 眼下
    /// 只在无人值守轮起作用，一并拒掉，免得以后和 `unattended` 解耦时漏判。
    /// 模式签名只覆盖 task_builder、chat / plan、team、focus、harness；其余字段以及显式的
    /// 空或未知 `chat_mode` 签名都看不出来，所以逐项判，签名只作兜底。
    pub(crate) fn plugin_origin_violation(&self) -> Option<&'static str> {
        let chat_mode = self.chat_mode.as_deref().unwrap_or(LITE_CHAT_MODE);
        let signature = self.canonical_mode_signature();
        let allowed_tools = self.allowed_tools.as_deref().unwrap_or_default();
        let checks = [
            (ineligible::SYSTEM_ORIGIN, self.system_origin.is_some()),
            (ineligible::UNATTENDED, self.unattended == Some(true)),
            (
                ineligible::PLAN_CONTEXT,
                self.plan_context
                    .as_ref()
                    .is_some_and(|plan| !plan.is_null()),
            ),
            (
                ineligible::UNATTENDED_PROFILE,
                text_present(self.unattended_profile.as_deref()),
            ),
            (ineligible::ALLOWED_TOOLS, !allowed_tools.is_empty()),
            (
                ineligible::SCHEDULE_RUN_ID,
                text_present(self.schedule_run_id.as_deref()),
            ),
            (ineligible::TEAM, self.team.is_some()),
            (ineligible::RESUME, self.resume),
            (ineligible::HARNESS_RESUME, self.harness_resume),
            (ineligible::COMPACT_ONLY, self.compact_only),
            (ineligible::TASK_BUILDER, self.task_builder == Some(true)),
            (ineligible::FOCUS, self.focus.is_some()),
            (ineligible::HARNESS, self.harness == Some(true)),
            (ineligible::CHAT_MODE, chat_mode != LITE_CHAT_MODE),
            (
                ineligible::MODE_SIGNATURE,
                signature != MODE_SIGNATURE_AGENT_LITE,
            ),
        ];
        checks
            .into_iter()
            .find_map(|(field, violated)| violated.then_some(field))
    }

    /// 审计的 `summon`：点名的 Skill 与能力的名称清单 JSON；都没点名时为 `None`。
    pub(crate) fn plugin_run_summon(&self) -> Option<String> {
        let skills = self.explicit_skills.as_deref().unwrap_or_default();
        let capabilities = self.explicit_capabilities.as_deref().unwrap_or_default();
        if skills.is_empty() && capabilities.is_empty() {
            return None;
        }
        let names = SummonNames {
            skills,
            capabilities,
        };
        serde_json::to_string(&names).ok()
    }

    /// 审计的 `has_capture`：按本轮带了图片附件推断。宿主分不出图片来自插件截图
    /// （`agent.capture`）还是别的途径，只能这样近似。
    pub(crate) fn plugin_run_has_capture(&self) -> bool {
        self.image_attachments
            .as_ref()
            .is_some_and(|images| !images.is_empty())
    }
}

/// 去掉首尾空白后非空（与 `checked_schedule_run_id` 判空口径一致）。
fn text_present(value: Option<&str>) -> bool {
    value.is_some_and(|text| !text.trim().is_empty())
}
