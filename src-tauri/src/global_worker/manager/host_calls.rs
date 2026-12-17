use serde_json::{json, Value};

use crate::plugin_worker::agent_grant_epoch::worker_permission_in_effect;
use crate::plugin_worker::token::WorkerTokenBroker;
use crate::plugin_worker::types::WorkerCaller;
use crate::storage::db::user_schema::open_user_db;

use super::host_params::{value_text, value_u64};
use super::rpc::WorkerHostRequest;
use super::GlobalWorkerManager;

pub(super) async fn dispatch_host_request(
    context: Option<(
        &WorkerTokenBroker,
        &WorkerCaller,
        &GlobalWorkerManager,
        bool,
    )>,
    request: &WorkerHostRequest,
) -> Result<Value, String> {
    let (tokens, caller, manager, allow_service) =
        context.ok_or_else(|| "PLUGIN_WORKER_HOST_CALL_NOT_AVAILABLE".to_owned())?;
    match request.method.as_str() {
        "host.fs.stat" => {
            let token = value_text(&request.params, "file_token")?;
            let path = value_text(&request.params, "path")?;
            tokens.stat_file(caller, token, path).await
        }
        "host.fs.read" => {
            let token = value_text(&request.params, "file_token")?;
            let path = value_text(&request.params, "path")?;
            let offset = value_u64(&request.params, "offset")?;
            let length = value_u64(&request.params, "length")?;
            let bytes = tokens
                .read_file_chunk(caller, token, path, offset, length)
                .await?;
            let eof = bytes.len() < length as usize;
            Ok(chunk_json(bytes, eof))
        }
        "host.net.fetch" => {
            ensure_worker_permission(manager, caller, "net.fetch")?;
            let policy = crate::plugin::host_net::NetTargetPolicy::from_local_grant(
                super::preview_host_calls::permission_granted(
                    manager,
                    caller,
                    crate::plugin::host_permissions::HOST_PERMISSION_NET_LOCAL,
                )?,
            );
            let mut params = request
                .params
                .as_object()
                .cloned()
                .ok_or_else(|| "PLUGIN_WORKER_NET_REQUEST_INVALID".to_owned())?;
            // `network_token` was an implementation-only requirement that never existed in
            // the public Worker protocol. Accept and ignore it for one compatibility cycle.
            params.remove("network_token");
            let credential_refs = params
                .remove("credential_refs")
                .map(parse_string_array)
                .transpose()?
                .unwrap_or_default();
            let explicit_response_type = params.contains_key("response_type");
            let response_type = params
                .get("response_type")
                .and_then(Value::as_str)
                .unwrap_or("base64")
                .to_owned();
            let filename = params
                .remove("file_name")
                .map(|value| {
                    value
                        .as_str()
                        .filter(|value| !value.is_empty() && value.len() <= 255)
                        .map(str::to_owned)
                        .ok_or_else(|| "PLUGIN_WORKER_NET_FILE_NAME_INVALID".to_owned())
                })
                .transpose()?;
            if let Some(body_base64) = params.remove("body_base64") {
                params.insert("body".to_owned(), body_base64);
                params.insert(
                    "body_encoding".to_owned(),
                    Value::String("base64".to_owned()),
                );
            }
            params.insert(
                "response_type".to_owned(),
                Value::String(response_type.clone()),
            );
            if response_type == "blob" {
                ensure_worker_permission(manager, caller, "storage.blob")?;
            }
            // Inline payloads still need room for JSON framing/base64 expansion. Blob responses
            // carry only metadata and can use the full Host network-body limit.
            const MAX_WORKER_INLINE_RESPONSE_BYTES: u64 = 20 * 1024 * 1024;
            let response_limit = if response_type == "blob" {
                crate::plugin::host_net::MAX_RESPONSE_BODY_BYTES
            } else {
                MAX_WORKER_INLINE_RESPONSE_BYTES
            };
            let requested_max = params
                .get("max_bytes")
                .and_then(Value::as_u64)
                .unwrap_or(response_limit)
                .min(response_limit);
            params.insert("max_bytes".to_owned(), Value::from(requested_max));

            let request_url = params
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| "PLUGIN_WORKER_NET_REQUEST_INVALID".to_owned())?;
            let scope = manager.account_scope.snapshot();
            let params_json =
                serde_json::to_string(&params).map_err(|_| "PLUGIN_WORKER_NET_REQUEST_INVALID")?;
            // OAuth 凭据遇到 401 时强制刷新一次再重试。
            let mut force_refresh = false;
            let fetched = loop {
                let credentials = crate::plugin::credentials::resolve_for_fetch(
                    &manager.keyring,
                    &manager.oauth,
                    &scope,
                    caller,
                    &credential_refs,
                    request_url,
                    force_refresh,
                )
                .await?;
                let fetched = crate::plugin::host_net::fetch_with_credentials(
                    &params_json,
                    credentials.injections,
                    policy,
                )
                .await
                .map_err(host_error)?;
                if fetched.status() == 401 && credentials.has_oauth && !force_refresh {
                    force_refresh = true;
                    continue;
                }
                break fetched;
            };
            let serialized = if response_type == "blob" {
                if manager.account_scope.snapshot().user_hash != scope.user_hash {
                    return Err("PLUGIN_WORKER_ACCOUNT_SCOPE_CHANGED".to_owned());
                }
                let blob = manager
                    .workspace
                    .blob_import_bytes_for_worker(
                        &caller.plugin_id,
                        &caller.worker_id,
                        fetched.bytes(),
                        filename.as_deref(),
                        fetched.content_type(),
                    )
                    .map_err(worker_blob_error)?;
                fetched.serialize_worker_blob(blob).map_err(host_error)?
            } else {
                fetched.serialize_inline().map_err(host_error)?
            };
            let response: Value = serde_json::from_str(&serialized)
                .map_err(|_| "PLUGIN_WORKER_NET_RESPONSE_INVALID".to_owned())?;
            if explicit_response_type {
                Ok(response)
            } else {
                // Protocol 2.0 workers released before tagged responses omitted response_type.
                // Preserve their fixed base64 result for one compatibility cycle.
                Ok(json!({
                    "status": response.get("status").cloned().unwrap_or(Value::Null),
                    "headers": response.get("headers").cloned().unwrap_or_else(|| json!({})),
                    "body_base64": response.get("body").cloned().unwrap_or_else(|| Value::String(String::new())),
                }))
            }
        }
        "host.blob.read" => {
            ensure_worker_permission(manager, caller, "storage.blob")?;
            let blob_id = value_text(&request.params, "blob_id")?;
            let offset = value_u64(&request.params, "offset")?;
            let length = value_u64(&request.params, "length")?;
            let (bytes, eof) = manager
                .workspace
                .worker_blob_read(
                    &caller.plugin_id,
                    &caller.worker_id,
                    blob_id,
                    offset,
                    length,
                )
                .map_err(worker_blob_error)?;
            Ok(chunk_json(bytes, eof))
        }
        "host.blob.delete" => {
            ensure_worker_permission(manager, caller, "storage.blob")?;
            let blob_id = value_text(&request.params, "blob_id")?;
            manager
                .workspace
                .worker_blob_delete(&caller.plugin_id, &caller.worker_id, blob_id)
                .map_err(worker_blob_error)?;
            Ok(json!({ "deleted": true }))
        }
        "host.schedule.upsert" => super::preview_host_calls::schedule_upsert(
            &manager.user_root(),
            caller,
            &request.params,
        ),
        "host.schedule.remove" => super::preview_host_calls::schedule_remove(
            &manager.user_root(),
            caller,
            &request.params,
        ),
        "host.schedule.pause" => {
            super::preview_host_calls::schedule_pause(&manager.user_root(), caller, &request.params)
        }
        "host.service.invoke" if allow_service => {
            let service_id = value_text(&request.params, "service_id")?;
            let method = value_text(&request.params, "method")?;
            let input = request.params.get("input").cloned().unwrap_or(Value::Null);
            manager
                .invoke_declared_service(caller, service_id, method, input)
                .await
                .map(|output| json!({ "output": output }))
        }
        method => super::extension_host_calls::dispatch(manager, caller, method, &request.params),
    }
}

fn chunk_json(bytes: Vec<u8>, eof: bool) -> Value {
    let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
    json!({ "data_base64": data, "eof": eof })
}

fn host_error(error: crate::commands::error::SerializableError) -> String {
    format!("{}:{}", error.code, error.message)
}

pub(super) fn ensure_worker_permission(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
    permission: &str,
) -> Result<(), String> {
    if super::preview_host_calls::permission_granted(manager, caller, permission)? {
        Ok(())
    } else {
        Err("PLUGIN_WORKER_PERMISSION_DENIED".to_owned())
    }
}

pub(super) fn worker_permission_granted(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
    permission: &str,
) -> Result<bool, String> {
    let conn =
        open_user_db(&manager.user_root()).map_err(|error| format!("PLUGIN_WORKER_DB:{error}"))?;
    // 含 Q-169：`agent.context` / `agent.events` 只认 7c 上线之后授予的行。
    worker_permission_in_effect(&conn, &caller.plugin_id, &caller.worker_id, permission)
        .map_err(|error| format!("PLUGIN_WORKER_DB:{error}"))
}

fn parse_string_array(value: Value) -> Result<Vec<String>, String> {
    value
        .as_array()
        .ok_or_else(|| "PLUGIN_CREDENTIAL_REFS_INVALID".to_owned())?
        .iter()
        .map(|item| {
            item.as_str()
                .filter(|value| !value.is_empty() && value.len() <= 64)
                .map(str::to_owned)
                .ok_or_else(|| "PLUGIN_CREDENTIAL_REFS_INVALID".to_owned())
        })
        .collect()
}

fn worker_blob_error(error: crate::plugin::workspace::PluginWorkspaceError) -> String {
    use crate::plugin::workspace::PluginWorkspaceError;
    let code = match &error {
        PluginWorkspaceError::NotFound => "PLUGIN_WORKER_BLOB_NOT_FOUND",
        PluginWorkspaceError::BlobItemTooLarge { .. } => "PLUGIN_WORKER_BLOB_TOO_LARGE",
        PluginWorkspaceError::BlobTotalQuotaExceeded { .. }
        | PluginWorkspaceError::QuotaExceeded => "PLUGIN_WORKER_BLOB_QUOTA_EXCEEDED",
        PluginWorkspaceError::UnsafePath => "PLUGIN_WORKER_BLOB_MEDIA_INVALID",
        PluginWorkspaceError::PermissionDenied => "PLUGIN_WORKER_PERMISSION_DENIED",
        _ => "PLUGIN_WORKER_BLOB_STORAGE_FAILED",
    };
    format!("{code}:{error}")
}
