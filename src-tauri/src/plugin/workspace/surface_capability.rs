//! 各界面会话（`SessionRecord.surface_kind`）对 `agent.*`、`account.*` 能力的拦截规则，
//! 对应 Q459 契约 §1、§2。在授权表之前判：命中即 `PermissionDenied`，授予了也不放行。
//!
//! | 界面 | `agent.lite`、`agent.trigger` | 其余 `agent.*` | `account.*` |
//! |---|---|---|---|
//! | 侧栏面板、整页（`workspace`）、开发预览 | 按授权 | 按授权 | 按授权 |
//! | 独立窗口、悬浮窗（`window`） | 按授权 | 拒绝 | 按授权 |
//! | 编辑器（`editor`）、标题栏（`topbar`） | 拒绝 | 拒绝 | 拒绝 |
//! | 示例卡「查看」浮层（`starter_view`） | 拒绝 | 拒绝 | 拒绝 |
//!
//! 查看浮层更窄（契约 starter-card-view §2）：能力只放 `ui.workspace`（Worker 调用走它）与
//! `storage.kv`，方法只放 [`STARTER_VIEW_ALLOWED_METHODS`]，其余一律 `PermissionDenied`；
//! `starter_view.apply` 反过来只有查看浮层能调。宿主不按方法名分发 bridge 调用，所以方法名单
//! 落在各入口：KV 与用量走 [`PluginWorkspaceService::authorized_method_session`]，窗口操作与
//! `surface.post_message` 走 [`surface_allows_window_calls`]；apply 由前端按 instanceId 找回卡片
//! 执行，宿主不重核。
//!
//! 开发预览另有自己的支持名单（`plugin_studio::preview_grants`），这里不放宽也不收紧。
//! 信息条（`profile.set_status`）在宿主没有会话，不经这里。

use crate::plugin::generated_workspace_protocol::{events, methods};
use crate::plugin::registry_permissions::{PERMISSION_AGENT_LITE, PERMISSION_AGENT_TRIGGER};

use super::editor_surface::EDITOR_SURFACE_KIND;
use super::window_surface::WINDOW_SURFACE_KIND;
use super::{PluginWorkspaceError, PluginWorkspaceService, SessionRecord};

/// 侧栏面板与整页共用的会话种类；两者在宿主不可区分。
pub(super) const WORKSPACE_SURFACE_KIND: &str = "workspace";
/// 标题栏挂件的会话种类。
pub(super) const TOPBAR_SURFACE_KIND: &str = "topbar";
/// 插件工作室开发预览的会话种类。
pub(super) const STUDIO_PREVIEW_SURFACE_KIND: &str = "studio_preview";
/// 示例卡「查看」浮层的会话种类；前端 `PLUGIN_SURFACE_KIND.STARTER_VIEW` 同值。
/// 协议 schema 的 `surface_kind` 枚举不加它：浮层不参与 `surface.post_message`。
pub(super) const STARTER_VIEW_SURFACE_KIND: &str = "starter_view";

/// 查看浮层放行的 bridge 方法与事件，默认拒绝；前端 `starterViewBridgeHandler` 用同一份名单。
pub(super) const STARTER_VIEW_ALLOWED_METHODS: &[&str] = &[
    methods::BRIDGE_READY,
    events::HOST_THEME_CHANGED,
    events::HOST_LOCALE_CHANGED,
    methods::WORKER_INVOKE,
    methods::WORKER_STATUS,
    methods::WORKER_CANCEL,
    methods::STORAGE_GET,
    methods::UI_REPORT_CRASH,
    methods::UI_CLOSE,
    methods::STARTER_VIEW_APPLY,
];
/// 查看浮层能核得到的能力：打开界面本身（Worker 调用按它核）与 KV（只读由方法名单保证）。
const STARTER_VIEW_ALLOWED_CAPABILITIES: &[&str] =
    &[UI_WORKSPACE_CAPABILITY, STORAGE_KV_CAPABILITY];
/// 跨窗口操作：反查发起方插件的入口（`session_plugin_id`）共用，任一项不放行就整体拒绝。
const WINDOW_CALL_METHODS: &[&str] = &[
    methods::WINDOW_OPEN,
    methods::WINDOW_CLOSE,
    methods::WINDOW_FOCUS,
    methods::SURFACE_POST_MESSAGE,
];
const UI_WORKSPACE_CAPABILITY: &str = "ui.workspace";
const STORAGE_KV_CAPABILITY: &str = "storage.kv";

const AGENT_CAPABILITY_PREFIX: &str = "agent.";
const ACCOUNT_CAPABILITY_PREFIX: &str = "account.";
/// 窗口里放开的 Agent 能力：由宿主转主窗口代发，不读写窗口内的上下文、事件或截图。
const WINDOW_ALLOWED_AGENT_CAPABILITIES: &[&str] =
    &[PERMISSION_AGENT_LITE, PERMISSION_AGENT_TRIGGER];

/// 某个界面会话是否禁止该能力。
pub(super) fn surface_denies(surface_kind: &str, capability: &str) -> bool {
    let agent = capability.starts_with(AGENT_CAPABILITY_PREFIX);
    let account = capability.starts_with(ACCOUNT_CAPABILITY_PREFIX);
    if surface_kind == WINDOW_SURFACE_KIND {
        return agent && !WINDOW_ALLOWED_AGENT_CAPABILITIES.contains(&capability);
    }
    if surface_kind == EDITOR_SURFACE_KIND || surface_kind == TOPBAR_SURFACE_KIND {
        return agent || account;
    }
    if surface_kind == STARTER_VIEW_SURFACE_KIND {
        return !STARTER_VIEW_ALLOWED_CAPABILITIES.contains(&capability);
    }
    false
}

/// 某个界面会话能否调这个 bridge 方法：查看浮层只放名单里的；`starter_view.apply` 只有查看浮层能调。
/// 其余方法对其他界面不在这里判，照旧按能力与授权表。
pub(super) fn surface_allows_method(surface_kind: &str, method: &str) -> bool {
    if surface_kind == STARTER_VIEW_SURFACE_KIND {
        return STARTER_VIEW_ALLOWED_METHODS.contains(&method);
    }
    method != methods::STARTER_VIEW_APPLY
}

/// 该会话能否发起窗口操作与 `surface.post_message`。
pub(super) fn surface_allows_window_calls(surface_kind: &str) -> bool {
    WINDOW_CALL_METHODS
        .iter()
        .all(|method| surface_allows_method(surface_kind, method))
}

impl PluginWorkspaceService {
    /// 先按能力与授权表核会话（`authorized_session`），再按会话种类核方法（[`surface_allows_method`]）。
    pub(super) fn authorized_method_session(
        &self,
        instance_id: &str,
        method: &str,
        capability: &str,
    ) -> Result<SessionRecord, PluginWorkspaceError> {
        let session = self.authorized_session(instance_id, capability)?;
        if !surface_allows_method(&session.surface_kind, method) {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        Ok(session)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::registry_permissions::{
        PERMISSION_ACCOUNT_BALANCE, PERMISSION_ACCOUNT_USAGE, PERMISSION_ACCOUNT_USAGE_MODELS,
    };

    const LITE: &str = PERMISSION_AGENT_LITE;
    const TRIGGER: &str = PERMISSION_AGENT_TRIGGER;
    const STORAGE_KV: &str = "storage.kv";
    /// 窗口里照旧拒绝的三项 Agent 能力（契约 §1）。
    const WINDOW_DENIED: [&str; 3] = ["agent.context", "agent.events", "agent.capture"];
    const ACCOUNT: [&str; 3] = [
        PERMISSION_ACCOUNT_BALANCE,
        PERMISSION_ACCOUNT_USAGE_MODELS,
        PERMISSION_ACCOUNT_USAGE,
    ];

    /// 断言 `surface` 下每项能力的判定都等于 `denied`。
    fn assert_all(surface: &str, capabilities: &[&str], denied: bool) {
        for capability in capabilities {
            let label = format!("{surface} {capability}");
            assert_eq!(surface_denies(surface, capability), denied, "{label}");
        }
    }

    #[test]
    fn window_allows_only_lite_and_trigger_among_agent_capabilities() {
        assert_all(WINDOW_SURFACE_KIND, &[LITE, TRIGGER, STORAGE_KV], false);
        assert_all(WINDOW_SURFACE_KIND, &WINDOW_DENIED, true);
        assert_all(WINDOW_SURFACE_KIND, &ACCOUNT, false);
    }

    #[test]
    fn editor_and_topbar_deny_every_agent_and_account_capability() {
        for surface in [EDITOR_SURFACE_KIND, TOPBAR_SURFACE_KIND] {
            assert_all(surface, &[LITE, TRIGGER], true);
            assert_all(surface, &WINDOW_DENIED, true);
            assert_all(surface, &ACCOUNT, true);
            assert_all(surface, &[STORAGE_KV], false);
        }
    }

    #[test]
    fn workspace_and_preview_are_left_to_grants() {
        for surface in [WORKSPACE_SURFACE_KIND, STUDIO_PREVIEW_SURFACE_KIND] {
            assert_all(surface, &[LITE, TRIGGER], false);
            assert_all(surface, &WINDOW_DENIED, false);
            assert_all(surface, &ACCOUNT, false);
        }
    }
}
