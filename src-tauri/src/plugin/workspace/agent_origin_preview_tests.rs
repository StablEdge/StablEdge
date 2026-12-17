//! 开发预览的插件来源发送：只认 `agent.trigger`（契约 v1 预览不支持 `agent.lite`，有也不多给）；
//! 转给 sidecar 的界面写 `workspace`，审计如实记 `studio_preview` 和保留 id。

use std::sync::Arc;

use super::*;
use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginRequestedPermission;
use crate::plugin::workspace::PreviewBinding;
use crate::plugin_worker::broker::tests::preview_worker_manifest;

const PREVIEW_PLUGIN_ID: &str = "com.example.agent-preview";
const PREVIEW_ISOLATION: &str = "sandboxed_plugin";
const PREVIEW_PACKAGE_DIR: &str = "preview-package";
const PLUGIN_UI_PORT: u16 = 43_217;

struct Preview {
    root: tempfile::TempDir,
    service: PluginWorkspaceService,
    instance_id: String,
}

/// 预览包把 `agent.lite`、`agent.trigger` 都声明在界面一侧，登记只授予 `grants`。
fn preview(grants: &[&str]) -> Preview {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let service = PluginWorkspaceService::new(
        user_root.join("plugin"),
        user_root.join("plugindata"),
        user_root.clone(),
    );
    let mut manifest = preview_worker_manifest(PREVIEW_PLUGIN_ID, PREVIEW_ISOLATION);
    manifest.requested_permissions = [AGENT_LITE, AGENT_TRIGGER]
        .map(|permission| PluginRequestedPermission {
            permission: permission.to_owned(),
            worker: HOST_WORKER_ID.to_owned(),
            optional: false,
            scope: None,
        })
        .to_vec();
    let package_root = user_root.join(PREVIEW_PACKAGE_DIR);
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        user_root,
        service.preview_data_root(),
    ));
    binding.grant(grants);
    let session = service
        .open_preview(&manifest, package_root, binding, PLUGIN_UI_PORT)
        .expect("preview session");
    Preview {
        root,
        service,
        instance_id: session.instance_id,
    }
}

#[test]
fn a_preview_passes_on_trigger_and_is_audited_as_studio_preview() {
    let triggered = preview(&[AGENT_TRIGGER]);
    let mut request = input(&triggered.instance_id);
    request.declared_plugin_id = PREVIEW_PLUGIN_ID.to_owned();
    request.declared_surface_kind = PAGE_ORIGIN_SURFACE_KIND.to_owned();
    let result = triggered.service.admit_agent_run(&request);
    let expected = AdmittedAgentRun {
        plugin_id: STUDIO_PREVIEW_PLUGIN_ID.to_owned(),
        surface_kind: WORKSPACE_SURFACE_KIND.to_owned(),
    };
    assert_eq!(result, Ok(expected));
    let row = only_row(triggered.root.path());
    assert_eq!(row.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert_eq!(row.surface_kind, STUDIO_PREVIEW_SURFACE_KIND);
    assert_eq!(row.outcome, OUTCOME_ACCEPTED);
}

#[test]
fn a_preview_with_only_lite_is_denied() {
    let lite_only = preview(&[AGENT_LITE]);
    let result = lite_only
        .service
        .admit_agent_run(&input(&lite_only.instance_id));
    assert_eq!(result, Err(AgentRunRejection::PermissionDenied));
    let row = only_row(lite_only.root.path());
    assert_eq!(row.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert_eq!(row.surface_kind, STUDIO_PREVIEW_SURFACE_KIND);
    assert_eq!(row.outcome, OUTCOME_REJECTED);
}
