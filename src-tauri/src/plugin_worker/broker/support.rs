use super::*;
use crate::plugin_worker::types::WorkerLayer;

pub(super) fn plugin_worker_key(plugin_id: &str, plugin_version: &str, worker_id: &str) -> String {
    format!(
        "{}{plugin_version}:{worker_id}",
        plugin_worker_key_prefix(plugin_id)
    )
}

/// 某插件全部版本、全部 worker 的 key 公共前缀；覆盖安装按它批量停进程。
pub(super) fn plugin_worker_key_prefix(plugin_id: &str) -> String {
    format!("plugin:{plugin_id}@")
}

pub(super) fn runtime_request(
    plugin_id: &str,
    plugin_version: &str,
    worker_id: &str,
) -> WorkerInvokeRequest {
    WorkerInvokeRequest {
        client_request_id: None,
        caller: crate::plugin_worker::types::WorkerCaller {
            plugin_id: plugin_id.to_owned(),
            plugin_version: plugin_version.to_owned(),
            worker_id: worker_id.to_owned(),
            worker_instance_id: format!("startup:{worker_id}"),
            workspace_id: None,
            workspace_instance_id: None,
            snapshot_version: None,
            skill_name: None,
            thread_id: None,
            stream_id: None,
            user_id: None,
            // 启动 / 健康探测不是 worker.invoke 调用方；取最低权限的缺省值。
            origin: crate::plugin_worker::types::WorkerCallerOrigin::Agent,
        },
        service_id: None,
        method: "worker.health".to_owned(),
        params_json: "{}".to_owned(),
        policy: WorkerExecutionPolicy::Sandbox,
        timeout_ms: Some(5_000),
    }
}

/// 审计里的层级：带 service_id 的调用是全局服务，其余是插件 Worker（两条审计记录同一口径）。
pub(super) fn audit_layer(request: &WorkerInvokeRequest) -> WorkerLayer {
    if request.service_id.is_some() {
        WorkerLayer::Global
    } else {
        WorkerLayer::Plugin
    }
}

/// 未知取值（含将来新增的层级）一律按 plugin 显示，不报错。
pub(super) fn parse_layer(value: &str) -> WorkerLayer {
    [WorkerLayer::Global, WorkerLayer::StudioPreviewConfirm]
        .into_iter()
        .find(|layer| layer.as_str() == value)
        .unwrap_or(WorkerLayer::Plugin)
}

pub(super) fn map_audit_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkerAuditRecord> {
    Ok(WorkerAuditRecord {
        audit_id: row.get(0)?,
        request_id: row.get(1)?,
        plugin_id: row.get(2)?,
        plugin_version: row.get(3)?,
        worker_id: row.get(4)?,
        worker_instance_id: row.get(5)?,
        service_id: row.get(6)?,
        layer: parse_layer(&row.get::<_, String>(7)?),
        method: row.get(8)?,
        policy: parse_policy(&row.get::<_, String>(9)?),
        status: row.get(10)?,
        error_code: row.get(11)?,
        duration_ms: row.get(12)?,
        created_at: row.get(13)?,
    })
}

pub(super) fn parse_policy(value: &str) -> WorkerExecutionPolicy {
    match value {
        "trusted" => WorkerExecutionPolicy::Trusted,
        "unrestricted" => WorkerExecutionPolicy::Unrestricted,
        _ => WorkerExecutionPolicy::Sandbox,
    }
}
