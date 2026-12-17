//! 插件来源的 Agent 发送在宿主的来源校验（Q459 契约 §6）。发送命令在插件绑定复核同一处
//! 调这里：按 `instance_id` 查界面会话，要求持有 `agent.lite` 或 `agent.trigger`；
//! `plugin_id`、`surface_kind` 以会话为准；请求不合格（调用方按请求字段判出）就拒，字段名
//! 只进告警日志。通过和拒绝都写一行 `plugin_agent_run` 审计；通过只表示交给后续发送流程，
//! 这一轮仍可能被后面的检查拒掉（见 `agent_run_audit::OUTCOME_ACCEPTED`）。
//!
//! 开发预览不拒：只凭 `agent.trigger` 通过（契约 v1 预览不支持 `agent.lite`，有也不多给），
//! 转给 sidecar 的 `surface_kind` 写 `workspace`，审计行如实记 `studio_preview`。

use crate::plugin::generated_workspace_protocol::errors;
use crate::plugin::registry_permissions::{PERMISSION_AGENT_LITE, PERMISSION_AGENT_TRIGGER};

use super::agent_run_audit::{AgentRunAuditRow, OUTCOME_ACCEPTED, OUTCOME_REJECTED};
use super::surface_capability::{STUDIO_PREVIEW_SURFACE_KIND, WORKSPACE_SURFACE_KIND};
use super::window_surface::WINDOW_SURFACE_KIND;
use super::{PluginWorkspaceError, PluginWorkspaceService, SessionRecord};

/// 契约 §8：`run_id` 1–128 字；审计里记下的前端自报值也按这个长度截断。
const MAX_ORIGIN_FIELD_CHARS: usize = 128;
/// 前端报的整页。宿主区分不了整页和侧栏（两者都是 `workspace` 会话），只用于审计标注，
/// 不能拿它做任何放行判断。
const PAGE_ORIGIN_SURFACE_KIND: &str = "page";
/// 会话已失效、拿不到宿主侧真实界面类型时审计记的界面类型。
const UNKNOWN_SURFACE_KIND: &str = "unknown";
/// 请求不合格被拒时的告警事件；字段名只进这条日志，不回给插件、不进审计行。
const INELIGIBLE_LOG_EVENT: &str = "plugin_agent_run_ineligible";

/// 一轮插件来源发送的校验输入。`declared_*` 是前端自报，只在找不到会话时用于审计。
#[derive(Debug, Clone, Default)]
pub struct PluginAgentRunInput {
    pub instance_id: String,
    pub run_id: String,
    pub declared_plugin_id: String,
    pub declared_surface_kind: String,
    pub thread_id: String,
    pub model_key: Option<String>,
    /// 只含名称清单的 JSON（`{"skills":[..],"capabilities":[{kind,target}]}`），没有点名为 `None`。
    pub summon: Option<String>,
    pub has_capture: bool,
    /// 调用方判出的不合格字段（宿主请求结构里的字段名）；`None` 表示是一轮普通 Lite 发送。
    /// 拒绝时只写进 `plugin_agent_run_ineligible` 告警日志。
    pub ineligible_field: Option<&'static str>,
}

/// 受理结果：覆盖请求里同名字段、原样转给 sidecar 的值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdmittedAgentRun {
    pub plugin_id: String,
    pub surface_kind: String,
}

/// 拒绝原因；错误码复用 `PLUGIN_WORKSPACE_*`（契约 §5）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentRunRejection {
    InvalidRequest,
    SessionExpired,
    PermissionDenied,
    RequestFailed,
}

impl AgentRunRejection {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => errors::PLUGIN_WORKSPACE_INVALID_REQUEST,
            Self::SessionExpired => errors::PLUGIN_WORKSPACE_SESSION_EXPIRED,
            Self::PermissionDenied => errors::PLUGIN_WORKSPACE_PERMISSION_DENIED,
            Self::RequestFailed => errors::PLUGIN_WORKSPACE_REQUEST_FAILED,
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidRequest => "plugin agent run is not a plain Agent Lite turn",
            Self::SessionExpired => "plugin surface session is invalid or expired",
            Self::PermissionDenied => "plugin surface may not start an Agent turn",
            Self::RequestFailed => "plugin agent run could not be verified",
        }
    }

    fn from_workspace_error(error: PluginWorkspaceError) -> Self {
        match error {
            PluginWorkspaceError::SessionExpired => Self::SessionExpired,
            PluginWorkspaceError::Storage => Self::RequestFailed,
            _ => Self::PermissionDenied,
        }
    }
}

impl PluginWorkspaceService {
    /// 校验一轮插件来源发送并写审计。拒绝时这轮不发，审计记 `rejected` 与错误码。
    pub fn admit_agent_run(
        &self,
        input: &PluginAgentRunInput,
    ) -> Result<AdmittedAgentRun, AgentRunRejection> {
        let run_id_valid =
            !input.run_id.is_empty() && input.run_id.chars().count() <= MAX_ORIGIN_FIELD_CHARS;
        let audit_run_id = if run_id_valid {
            input.run_id.clone()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        let session = match self.origin_session(&input.instance_id) {
            Ok(session) => session,
            Err(rejection) => {
                self.record_agent_run(&rejected_row(input, audit_run_id, None, rejection));
                return Err(rejection);
            }
        };
        let verdict = if run_id_valid {
            self.verify_origin(&session, input)
        } else {
            Err(AgentRunRejection::InvalidRequest)
        };
        match verdict {
            Ok(admitted) => {
                let audit_surface = audit_surface_kind(&session, &admitted);
                let row = audit_row(input, audit_run_id, &session, audit_surface);
                self.record_agent_run(&row);
                Ok(admitted)
            }
            Err(rejection) => {
                let row = rejected_row(input, audit_run_id, Some(&session), rejection);
                self.record_agent_run(&row);
                Err(rejection)
            }
        }
    }

    /// 只按实例与当前账号找会话，能力判定交给 [`Self::verify_origin`]。
    fn origin_session(&self, instance_id: &str) -> Result<SessionRecord, AgentRunRejection> {
        let scope = self.scope_user_hash();
        self.sessions
            .read()
            .map_err(|_| AgentRunRejection::RequestFailed)?
            .values()
            .find(|record| record.instance_id == instance_id && record.scope_user_hash == scope)
            .cloned()
            .ok_or(AgentRunRejection::SessionExpired)
    }

    fn verify_origin(
        &self,
        session: &SessionRecord,
        input: &PluginAgentRunInput,
    ) -> Result<AdmittedAgentRun, AgentRunRejection> {
        let instance_id = &session.instance_id;
        let authorized = if session.preview_source.is_some() {
            self.authorized_session(instance_id, PERMISSION_AGENT_TRIGGER)
        } else {
            match self.authorized_session(instance_id, PERMISSION_AGENT_LITE) {
                Err(PluginWorkspaceError::PermissionDenied) => {
                    self.authorized_session(instance_id, PERMISSION_AGENT_TRIGGER)
                }
                other => other,
            }
        };
        let authorized = authorized.map_err(AgentRunRejection::from_workspace_error)?;
        if let Some(field) = input.ineligible_field {
            let rejection = AgentRunRejection::InvalidRequest;
            tracing::warn!(
                event = INELIGIBLE_LOG_EVENT,
                plugin_id = %authorized.plugin_id,
                reject_code = rejection.code(),
                ineligible_field = field,
                "plugin agent run rejected: ineligible request field"
            );
            return Err(rejection);
        }
        let surface_kind = forwarded_surface_kind(&authorized, &input.declared_surface_kind)
            .ok_or(AgentRunRejection::PermissionDenied)?;
        Ok(AdmittedAgentRun {
            plugin_id: authorized.plugin_id,
            surface_kind: surface_kind.to_owned(),
        })
    }
}

/// 转给 sidecar 的界面类型，只有 workspace、page、window 三种。`workspace` 会话里前端报
/// `page` 才照用（宿主核不了，只作审计标注），报别的一律改成 `workspace`。
fn forwarded_surface_kind(session: &SessionRecord, declared: &str) -> Option<&'static str> {
    match session.surface_kind.as_str() {
        WORKSPACE_SURFACE_KIND if declared == PAGE_ORIGIN_SURFACE_KIND => {
            Some(PAGE_ORIGIN_SURFACE_KIND)
        }
        WORKSPACE_SURFACE_KIND | STUDIO_PREVIEW_SURFACE_KIND => Some(WORKSPACE_SURFACE_KIND),
        WINDOW_SURFACE_KIND => Some(WINDOW_SURFACE_KIND),
        _ => None,
    }
}

/// 审计记宿主看到的会话类型；只有 `workspace` 会话才用前端报的 workspace / page。
fn audit_surface_kind(session: &SessionRecord, admitted: &AdmittedAgentRun) -> String {
    if session.surface_kind == WORKSPACE_SURFACE_KIND {
        admitted.surface_kind.clone()
    } else {
        session.surface_kind.clone()
    }
}

fn clamp(value: &str) -> String {
    value.chars().take(MAX_ORIGIN_FIELD_CHARS).collect()
}

/// 不带会话信息的审计行骨架；插件与界面由调用方填。
fn base_row(
    input: &PluginAgentRunInput,
    run_id: String,
    plugin_id: String,
    surface_kind: String,
) -> AgentRunAuditRow {
    AgentRunAuditRow {
        run_id,
        plugin_id,
        plugin_version: None,
        workspace_id: None,
        surface_kind,
        thread_id: (!input.thread_id.is_empty()).then(|| clamp(&input.thread_id)),
        model_key: input.model_key.as_deref().map(clamp),
        summon: input.summon.clone(),
        has_capture: input.has_capture,
        outcome: OUTCOME_ACCEPTED,
        reject_code: None,
        created_at: chrono::Utc::now().timestamp_millis(),
    }
}

fn audit_row(
    input: &PluginAgentRunInput,
    run_id: String,
    session: &SessionRecord,
    surface_kind: String,
) -> AgentRunAuditRow {
    AgentRunAuditRow {
        plugin_version: Some(session.version.clone()),
        workspace_id: Some(session.workspace_id.clone()),
        ..base_row(input, run_id, session.plugin_id.clone(), surface_kind)
    }
}

/// 拒绝行：有会话时按会话记插件与界面，没有时只能记前端自报的插件 id。
fn rejected_row(
    input: &PluginAgentRunInput,
    run_id: String,
    session: Option<&SessionRecord>,
    rejection: AgentRunRejection,
) -> AgentRunAuditRow {
    let mut row = match session {
        Some(session) => audit_row(input, run_id, session, session.surface_kind.clone()),
        None => base_row(
            input,
            run_id,
            clamp(&input.declared_plugin_id),
            UNKNOWN_SURFACE_KIND.to_owned(),
        ),
    };
    row.outcome = OUTCOME_REJECTED;
    row.reject_code = Some(rejection.code());
    row
}

#[cfg(test)]
#[path = "agent_origin_tests.rs"]
mod tests;
