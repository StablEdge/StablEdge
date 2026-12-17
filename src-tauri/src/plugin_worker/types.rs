use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkerExecutionPolicy {
    Sandbox,
    Trusted,
    Unrestricted,
}

impl WorkerExecutionPolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sandbox => "sandbox",
            Self::Trusted => "trusted",
            Self::Unrestricted => "unrestricted",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkerLayer {
    Plugin,
    Global,
    /// 工作室预览「本电脑模式」确认行，只由宿主在启动预览时写入（broker 只写前两种）。
    StudioPreviewConfirm,
}

impl WorkerLayer {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Plugin => "plugin",
            Self::Global => "global",
            Self::StudioPreviewConfirm => "studio_preview_confirm",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkerLifecycleState {
    InstalledDisabled,
    Resolving,
    Starting,
    Handshaking,
    Ready,
    Quiescing,
    Stopping,
    FailedTransient,
    BlockedDependency,
    BlockedPermission,
    Incompatible,
    Quarantined,
}

impl WorkerLifecycleState {
    pub fn from_storage(value: &str) -> Self {
        match value {
            "resolving" => Self::Resolving,
            "starting" => Self::Starting,
            "handshaking" => Self::Handshaking,
            "ready" => Self::Ready,
            "quiescing" => Self::Quiescing,
            "stopping" => Self::Stopping,
            "failed_transient" => Self::FailedTransient,
            "blocked_dependency" => Self::BlockedDependency,
            "blocked_permission" => Self::BlockedPermission,
            "incompatible" => Self::Incompatible,
            "quarantined" => Self::Quarantined,
            _ => Self::InstalledDisabled,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct WorkerCaller {
    pub plugin_id: String,
    pub plugin_version: String,
    pub worker_id: String,
    pub worker_instance_id: String,
    pub workspace_id: Option<String>,
    pub workspace_instance_id: Option<String>,
    pub snapshot_version: Option<u64>,
    pub skill_name: Option<String>,
    pub thread_id: Option<String>,
    pub stream_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub user_id: Option<String>,
    /// 调用来源，**只由宿主写入**：反序列化时一律丢弃外部传入值并取缺省 `agent`
    /// （fail closed），各入口再显式覆盖。随 `worker.invoke` 的 `context` 交给插件。
    #[serde(default, deserialize_with = "discard_external_origin")]
    pub origin: WorkerCallerOrigin,
}

/// `WorkerCaller.origin` 的封闭取值。插件侧只应判断是否等于 `host`。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkerCallerOrigin {
    /// Agent 经 security 路由调用；也是缺省值，没显式标注来源的调用按 Agent 处理。Agent 来源不再是
    /// 最低权限：`host.agent.context.get` 以它为放行条件之一（还要带齐四项界面绑定并通过会话复核，
    /// 所以漏标的入口最多读到本插件界面自己发布的快照）。新增调用入口必须显式写 `origin`。
    #[default]
    Agent,
    /// 前端、插件窗口、工作区 iframe、顶栏按钮。
    Surface,
    /// IM 渠道 `!call`。
    Channel,
    /// 插件事件通道投递。
    Event,
    /// 插件定时 / 启动 / 唤醒触发器。
    Trigger,
    /// 宿主自身（`control.*` 通知与续跑）。
    Host,
}

/// 无论外部传什么都丢弃：Python、插件窗口、前端不能借反序列化冒充宿主。
fn discard_external_origin<'de, D>(deserializer: D) -> Result<WorkerCallerOrigin, D::Error>
where
    D: serde::Deserializer<'de>,
{
    serde::de::IgnoredAny::deserialize(deserializer)?;
    Ok(WorkerCallerOrigin::Agent)
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct WorkerInvokeRequest {
    pub client_request_id: Option<String>,
    pub caller: WorkerCaller,
    pub service_id: Option<String>,
    pub method: String,
    pub params_json: String,
    pub policy: WorkerExecutionPolicy,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct WorkerInvokeResult {
    pub request_id: String,
    pub result_json: String,
    pub duration_ms: u64,
    pub service_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct WorkerAuditRecord {
    pub audit_id: String,
    pub request_id: String,
    pub plugin_id: String,
    pub plugin_version: Option<String>,
    pub worker_id: Option<String>,
    pub worker_instance_id: Option<String>,
    pub service_id: Option<String>,
    pub layer: WorkerLayer,
    pub method: String,
    pub policy: WorkerExecutionPolicy,
    pub status: String,
    pub error_code: Option<String>,
    pub duration_ms: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct WorkerRuntimeRecord {
    pub plugin_id: String,
    pub plugin_version: String,
    pub worker_id: String,
    pub instance_id: Option<String>,
    pub state: WorkerLifecycleState,
    pub crash_count: u32,
    pub last_error_code: Option<String>,
    pub updated_at: i64,
}

#[cfg(test)]
mod origin_tests {
    use super::*;

    fn caller_json(origin: Option<&str>) -> serde_json::Value {
        let mut value = serde_json::json!({
            "plugin_id": "p", "plugin_version": "1.0.0", "worker_id": "main",
            "worker_instance_id": "i", "workspace_id": null, "workspace_instance_id": null,
            "snapshot_version": null, "skill_name": null, "thread_id": "t", "stream_id": "s"
        });
        if let Some(origin) = origin {
            value["origin"] = serde_json::json!(origin);
        }
        value
    }

    #[test]
    fn external_origin_is_discarded_and_defaults_to_agent() {
        for origin in [None, Some("host"), Some("surface"), Some("bogus")] {
            let caller: WorkerCaller = serde_json::from_value(caller_json(origin)).unwrap();
            assert_eq!(caller.origin, WorkerCallerOrigin::Agent, "{origin:?}");
        }
    }

    #[test]
    fn host_written_origin_reaches_the_plugin_context() {
        let mut caller: WorkerCaller = serde_json::from_value(caller_json(None)).unwrap();
        for (origin, wire) in [
            (WorkerCallerOrigin::Agent, "agent"),
            (WorkerCallerOrigin::Surface, "surface"),
            (WorkerCallerOrigin::Channel, "channel"),
            (WorkerCallerOrigin::Event, "event"),
            (WorkerCallerOrigin::Trigger, "trigger"),
            (WorkerCallerOrigin::Host, "host"),
        ] {
            caller.origin = origin;
            let context = serde_json::to_value(&caller).unwrap();
            assert_eq!(context["origin"], wire);
        }
    }
}
