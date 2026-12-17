//! 预览会话的 `agent.context` / `agent.events` / `agent.trigger`（8-9）：插件自己能发布、读回
//! 状态快照，也能留触发审计；停止、切账号后都失败。Agent 一侧的入口（读快照的绑定校验、
//! 宿主发事件、Agent 调插件动作）拿保留 id 一律被拒，所以预览里订阅得上，但不会有事件来。

use std::sync::{Arc, Mutex};

use super::*;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::registry_preview_anchor::anchor_preview_at;
use crate::plugin::workspace::PluginWorkspaceError::{Disabled, PermissionDenied, SessionExpired};
use crate::plugin::workspace::{
    PluginWorkspaceAgentTriggerAuditRequest, PluginWorkspaceContextSnapshot, PluginWorkspaceError,
};

const AGENT_CONTEXT: &str = "agent.context";
const AGENT_EVENTS: &str = "agent.events";
const AGENT_TRIGGER: &str = "agent.trigger";
const AGENT_CAPABILITIES: [&str; 3] = [AGENT_CONTEXT, AGENT_EVENTS, AGENT_TRIGGER];
/// [`preview_worker_manifest`] 里唯一的界面 workspace。
const WORKSPACE_ID: &str = "main";
const CONTEXT_JSON: &str = r#"{"draft":"preview"}"#;
const EVENT: &str = "preview.ping";
const TRIGGER_ID: &str = "trigger-preview";
const THREAD_ID: &str = "thread-preview";

/// 声明三种 `agent.*` 的预览，按 `grants` 授予；同真实预览一样写好保留 id 的锚点行。
fn agent_preview(grants: &[&str]) -> Fixture {
    let declared = AGENT_CAPABILITIES
        .map(|permission| requested(permission, HOST_WORKER_ID, false))
        .to_vec();
    let fixture = fixture(declared, grants);
    anchor_preview_at(fixture.root.path()).expect("anchor");
    fixture
}

impl Fixture {
    fn publish(&self) -> Result<PluginWorkspaceContextSnapshot, PluginWorkspaceError> {
        self.service
            .publish_context(&self.instance_id, CONTEXT_JSON)
    }

    fn read(&self) -> Result<Option<PluginWorkspaceContextSnapshot>, PluginWorkspaceError> {
        self.service.get_context(&self.instance_id)
    }

    fn audit_trigger(&self) -> Result<(), PluginWorkspaceError> {
        self.service
            .audit_agent_trigger(&PluginWorkspaceAgentTriggerAuditRequest {
                instance_id: self.instance_id.clone(),
                trigger_id: TRIGGER_ID.to_owned(),
                thread_id: THREAD_ID.to_owned(),
                has_capture: false,
            })
    }
}

#[test]
fn the_preview_reads_back_what_it_published() {
    let fixture = agent_preview(&AGENT_CAPABILITIES);
    let published = fixture.publish().expect("publish");
    let read = fixture.read().expect("read").expect("snapshot");
    assert_eq!(read.version, published.version);
    assert_eq!(read.context_json, published.context_json);
}

#[test]
fn ungranted_agent_capabilities_are_denied() {
    let fixture = agent_preview(&[]);
    assert!(matches!(fixture.publish(), Err(PermissionDenied)));
    assert!(matches!(fixture.read(), Err(PermissionDenied)));
    assert!(matches!(fixture.audit_trigger(), Err(PermissionDenied)));
}

#[test]
fn other_instances_cannot_read_the_preview_context() {
    let fixture = agent_preview(&AGENT_CAPABILITIES);
    fixture.publish().expect("publish");
    let other = agent_preview(&AGENT_CAPABILITIES);
    let borrowed = other.service.get_context(&fixture.instance_id);
    assert!(matches!(borrowed, Err(SessionExpired)));
    assert!(other.read().expect("own read").is_none());
}

#[test]
fn stopping_or_switching_accounts_fails_publish_and_read() {
    let stopped = agent_preview(&AGENT_CAPABILITIES);
    stopped.publish().expect("publish");
    stopped.binding.revoke();
    assert!(matches!(stopped.publish(), Err(SessionExpired)));
    assert!(matches!(stopped.read(), Err(SessionExpired)));
    let switched = agent_preview(&AGENT_CAPABILITIES);
    switched.publish().expect("publish");
    switched.switch_account();
    assert!(matches!(switched.publish(), Err(SessionExpired)));
    assert!(matches!(switched.read(), Err(SessionExpired)));
}

/// Agent 读快照前的绑定校验：保留 id 在注册表里只有锚点行（没有 skill 入口），工程真实 id
/// 又对不上会话的保留 id，两种绑定都被拒。
#[test]
fn the_agent_cannot_bind_to_the_preview() {
    let fixture = agent_preview(&AGENT_CAPABILITIES);
    let version = fixture.publish().expect("publish").version;
    let service = &fixture.service;
    for plugin_id in [STUDIO_PREVIEW_PLUGIN_ID, PREVIEW_PLUGIN_ID] {
        let skill_name = format!("plugin.{plugin_id}");
        let bound = service.validate_agent_binding(
            &fixture.instance_id,
            plugin_id,
            WORKSPACE_ID,
            version,
            &skill_name,
        );
        assert!(matches!(bound, Err(PermissionDenied)), "{plugin_id}");
    }
}

/// 宿主给保留 id 发事件、Agent 调预览的插件动作都被拒，界面一侧收不到任何派发。
#[test]
fn the_host_cannot_emit_events_to_the_reserved_id() {
    let fixture = agent_preview(&AGENT_CAPABILITIES);
    let actions = Arc::new(Mutex::new(Vec::new()));
    let sink = actions.clone();
    let service = &fixture.service;
    service.attach_emitter(move |action| sink.lock().expect("actions").push(action.action));
    let instance_id = Some(fixture.instance_id.as_str());
    let payload = serde_json::json!({});
    let emitted = service.request_emit(
        STUDIO_PREVIEW_PLUGIN_ID,
        WORKSPACE_ID,
        EVENT,
        payload.clone(),
        instance_id,
    );
    assert!(matches!(emitted, Err(Disabled)));
    let invoked = service.request_invoke_action(&fixture.instance_id, EVENT, payload, None, None);
    assert!(matches!(invoked, Err(Disabled)));
    assert!(actions.lock().expect("actions").is_empty());
}

/// `agent.trigger` 在宿主侧唯一的判定点是触发审计：授予后能记，停止后报会话过期。
#[test]
fn trigger_audit_follows_the_preview_lifecycle() {
    let fixture = agent_preview(&AGENT_CAPABILITIES);
    fixture.audit_trigger().expect("audit");
    fixture.binding.revoke();
    assert!(matches!(fixture.audit_trigger(), Err(SessionExpired)));
}
