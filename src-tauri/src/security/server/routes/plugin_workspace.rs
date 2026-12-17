use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Response, StatusCode},
    Json,
};
use serde::Deserialize;

use crate::security::server::{auth, SecurityState};

mod action_error;
mod asset;
mod capture_view;
mod constants;
mod context;
mod invoke_action;
mod worker_errors;
use action_error::workspace_status;
pub(crate) use action_error::WorkspaceActionError;
use asset::{asset_response, host_asset_response, inject_bridge, static_blob_content_type};
use constants::{ACTION_APPLY_WINDOW, PLUGIN_CSP};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum PluginWorkspaceActionRequest {
    List,
    Open {
        plugin_id: String,
        workspace_id: String,
        placement: crate::plugin::manifest::PluginWorkspacePlacement,
        /// 发起 open 的对话；UI 把插件锚定到它，缺省时落到当前活动对话。
        #[serde(default)]
        thread_id: Option<String>,
    },
    Close,
    GetContext {
        instance_id: String,
        plugin_id: String,
        workspace_id: String,
        snapshot_version: u64,
        skill_name: String,
    },
    Emit {
        plugin_id: String,
        workspace_id: String,
        event: String,
        payload: serde_json::Value,
    },
    InvokeAction {
        instance_id: String,
        plugin_id: String,
        workspace_id: String,
        snapshot_version: u64,
        skill_name: String,
        thread_id: Option<String>,
        stream_id: Option<String>,
        event: String,
        payload: serde_json::Value,
    },
    CaptureView {
        instance_id: String,
        plugin_id: String,
        workspace_id: String,
        snapshot_version: u64,
        skill_name: String,
        thread_id: String,
        provider_id: String,
    },
    /// 把宿主磁盘上的图片存进插件私有 blob 区，回一个可直接写进 Markdown 的
    /// 相对地址。字节由宿主读、宿主写，全程不经过 bridge 也不进模型上下文——
    /// 这正是「Agent 想给笔记配图」以前只能 base64 灌上下文的那条路。
    AttachBlob {
        instance_id: String,
        plugin_id: String,
        workspace_id: String,
        snapshot_version: u64,
        skill_name: String,
        path: String,
        thread_id: Option<String>,
    },
    /// Agent 把宿主文件交给任意已绑定插件。与 UI 拖放共用 manifest `drops`
    /// 和 `storage.blob` 校验，插件只收到 blob 引用，不接触 OS 路径。
    AttachFiles {
        instance_id: String,
        plugin_id: String,
        workspace_id: String,
        snapshot_version: u64,
        skill_name: String,
        paths: Vec<String>,
        thread_id: Option<String>,
    },
    /// 只读：绑定插件最近失败的 Worker 调用（审计表摘录），界面与 activation 绑定都可用。
    WorkerErrors(worker_errors::WorkerErrorsRequest),
}

pub(crate) async fn plugin_workspace_action(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PluginWorkspaceActionRequest>,
) -> Result<Json<serde_json::Value>, WorkspaceActionError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(StatusCode::UNAUTHORIZED.into());
    }
    match request {
        PluginWorkspaceActionRequest::List => {
            let workspaces = state
                .plugin_workspace
                .list()
                .map_err(WorkspaceActionError::from_workspace)?;
            Ok(Json(serde_json::json!({ "workspaces": workspaces })))
        }
        PluginWorkspaceActionRequest::Open {
            plugin_id,
            workspace_id,
            placement,
            thread_id,
        } => {
            state
                .plugin_workspace
                .request_open(&plugin_id, &workspace_id, placement, thread_id)
                .map_err(WorkspaceActionError::from_workspace)?;
            Ok(Json(serde_json::json!({ "accepted": true })))
        }
        PluginWorkspaceActionRequest::Close => {
            state
                .plugin_workspace
                .request_close()
                .map_err(WorkspaceActionError::from_workspace)?;
            Ok(Json(serde_json::json!({ "accepted": true })))
        }
        PluginWorkspaceActionRequest::GetContext {
            instance_id,
            plugin_id,
            workspace_id,
            snapshot_version,
            skill_name,
        } => context::get_context(
            &state,
            &instance_id,
            &plugin_id,
            &workspace_id,
            snapshot_version,
            &skill_name,
        ),
        PluginWorkspaceActionRequest::Emit {
            plugin_id,
            workspace_id,
            event,
            payload,
        } => {
            state
                .plugin_workspace
                .request_emit(&plugin_id, &workspace_id, &event, payload, None)
                .map_err(WorkspaceActionError::from_workspace)?;
            Ok(Json(serde_json::json!({ "accepted": true })))
        }
        PluginWorkspaceActionRequest::InvokeAction {
            instance_id,
            plugin_id,
            workspace_id,
            snapshot_version,
            skill_name,
            thread_id,
            stream_id,
            event,
            payload,
        } => {
            let request = invoke_action::InvokeActionRequest {
                instance_id,
                plugin_id,
                workspace_id,
                snapshot_version,
                skill_name,
                thread_id,
                stream_id,
                event,
                payload,
            };
            invoke_action::invoke_action(&state, request).await
        }
        PluginWorkspaceActionRequest::CaptureView {
            instance_id,
            plugin_id,
            workspace_id,
            snapshot_version,
            skill_name,
            thread_id,
            provider_id,
        } => {
            capture_view::capture_view(
                &state,
                capture_view::CaptureViewRequest {
                    instance_id,
                    plugin_id,
                    workspace_id,
                    snapshot_version,
                    skill_name,
                    thread_id,
                    provider_id,
                },
            )
            .await
        }
        PluginWorkspaceActionRequest::AttachBlob {
            instance_id,
            plugin_id,
            workspace_id,
            snapshot_version,
            skill_name,
            path,
            thread_id,
        } => {
            state
                .plugin_workspace
                .validate_agent_binding(
                    &instance_id,
                    &plugin_id,
                    &workspace_id,
                    snapshot_version,
                    &skill_name,
                )
                .map_err(WorkspaceActionError::from_workspace)?;
            let effective = crate::security::server::extractors::resolve_path_with_thread(
                &state,
                &path,
                thread_id.as_deref(),
            )
            .await
            .map_err(|_| StatusCode::FORBIDDEN)?;
            let resolved = {
                let guard = state.fs_guard.read().await;
                guard
                    .validate_path_for_thread(&effective, thread_id.as_deref())
                    .map_err(|_| StatusCode::FORBIDDEN)?
            };
            let workspace = state.plugin_workspace.clone();
            let import_instance = instance_id.clone();
            let blob = tokio::task::spawn_blocking(move || {
                let metadata = std::fs::metadata(&resolved).map_err(|_| StatusCode::NOT_FOUND)?;
                if !metadata.is_file() {
                    return Err(StatusCode::BAD_REQUEST.into());
                }
                // 先看元数据再读：越限的文件不该先被整个读进内存。
                if metadata.len() > workspace.blob_item_limit() {
                    return Err(StatusCode::PAYLOAD_TOO_LARGE.into());
                }
                let bytes = std::fs::read(&resolved).map_err(|_| StatusCode::NOT_FOUND)?;
                let filename = resolved
                    .file_name()
                    .and_then(|value| value.to_str())
                    .map(|value| value.chars().take(255).collect::<String>());
                workspace
                    .blob_import_bytes(&import_instance, &bytes, filename.as_deref())
                    .map_err(WorkspaceActionError::from_workspace)
            })
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)??;
            tracing::info!(
                event = "plugin_workspace_blob_attached",
                instance_id = %instance_id,
                blob_id = %blob.blob_id,
                media_type = %blob.media_type,
                size_bytes = blob.size_bytes,
                "attached a host file to plugin blob storage"
            );
            Ok(serde_json::to_value(blob)
                .map(Json)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?)
        }
        PluginWorkspaceActionRequest::AttachFiles {
            instance_id,
            plugin_id,
            workspace_id,
            snapshot_version,
            skill_name,
            paths,
            thread_id,
        } => {
            state
                .plugin_workspace
                .validate_agent_binding(
                    &instance_id,
                    &plugin_id,
                    &workspace_id,
                    snapshot_version,
                    &skill_name,
                )
                .map_err(WorkspaceActionError::from_workspace)?;
            let mut resolved_paths = Vec::with_capacity(paths.len());
            for path in paths {
                let effective = crate::security::server::extractors::resolve_path_with_thread(
                    &state,
                    &path,
                    thread_id.as_deref(),
                )
                .await
                .map_err(|_| StatusCode::FORBIDDEN)?;
                let resolved = {
                    let guard = state.fs_guard.read().await;
                    guard
                        .validate_path_for_thread(&effective, thread_id.as_deref())
                        .map_err(|_| StatusCode::FORBIDDEN)?
                };
                resolved_paths.push(resolved.to_string_lossy().into_owned());
            }
            let workspace = state.plugin_workspace.clone();
            let ingest_instance = instance_id.clone();
            let files = tokio::task::spawn_blocking(move || {
                workspace.ingest_dropped_files(&ingest_instance, &resolved_paths)
            })
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .map_err(WorkspaceActionError::from_workspace)?;
            tracing::info!(
                event = "plugin_workspace_files_attached",
                instance_id = %instance_id,
                file_count = files.len(),
                "attached host files using workspace drop policy"
            );
            Ok(Json(serde_json::json!({ "files": files })))
        }
        PluginWorkspaceActionRequest::WorkerErrors(request) => {
            worker_errors::read(&state, request).await
        }
    }
}

pub(crate) async fn plugin_workspace_asset(
    State(state): State<SecurityState>,
    Path((token, path)): Path<(String, String)>,
) -> Result<Response<Body>, StatusCode> {
    if let Some(response) = host_asset_response(&state, &token, &path) {
        return response;
    }
    if let Some(blob_id) = path.strip_prefix("__blob/") {
        let workspace = state.plugin_workspace.clone();
        let blob_token = token.clone();
        let blob_id = blob_id.to_string();
        let (media_type, bytes) =
            tokio::task::spawn_blocking(move || workspace.blob_bytes(&blob_token, &blob_id))
                .await
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
                .map_err(|error| workspace_status(&error))?;
        // 只回吐映射得回静态常量的类型。库里的字符串即使被改成 `text/html`
        // 也落不到响应头上，插件拿不到「用宿主同源吐可执行内容」的能力。
        let content_type = static_blob_content_type(&media_type).ok_or(StatusCode::FORBIDDEN)?;
        return Ok(asset_response(bytes, content_type, false));
    }
    let workspace = state.plugin_workspace.clone();
    let asset_token = token.clone();
    let asset = tokio::task::spawn_blocking(move || workspace.asset(&asset_token, &path))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map_err(|error| workspace_status(&error))?;
    let host_theme = state.plugin_workspace.uses_host_theme(&token);
    let bytes = if asset.is_html {
        inject_bridge(asset.bytes, &token, host_theme)?
    } else {
        asset.bytes
    };
    Ok(asset_response(bytes, asset.content_type, asset.is_html))
}

#[cfg(test)]
#[path = "plugin_workspace_tests.rs"]
mod tests;
