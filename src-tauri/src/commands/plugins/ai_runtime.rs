use std::sync::Arc;

use serde::Deserialize;
#[cfg(feature = "gui")]
use tauri::State;

use crate::ai_runtime::{AiRuntimeService, AiRuntimeSpec, RequestBlob, RequestBody};
use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::package_read;
use crate::plugin::registry::PluginRecord;
use crate::sac::runtime_gate::ensure_runtime_installable;
use crate::state::{AccountScopeToken, AppState};

const MAX_COMPANION_BYTES: u64 = 512 * 1024;
/// companion 脚本的 media type。宿主只接受 Python：这段代码会在沙箱外被解释执行，
/// 允许其它类型等于允许任意可执行文件。
const COMPANION_MEDIA_TYPE: &str = "text/x-python";
/// `runtime.log_tail` 未指定 limit 时返回的行数。
const LOG_TAIL_DEFAULT: u64 = 60;

#[derive(Debug, Deserialize, specta::Type)]
pub struct PluginAiRuntimeRequest {
    pub instance_id: String,
    pub operation: String,
    pub input_json: String,
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_ai_runtime_invoke(
    state: State<'_, AppState>,
    request: PluginAiRuntimeRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<String> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "plugin_ai_runtime_invoke",
    )?;
    let input: serde_json::Value = serde_json::from_str(&request.input_json)
        .map_err(|_| runtime_error("AI_RUNTIME_INPUT_INVALID"))?;
    let plugin_id = state
        .plugin_workspace
        .runtime_plugin_id(&request.instance_id)
        .map_err(runtime_workspace_error)?;
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .map_err(|_| runtime_error("AI_RUNTIME_PLUGIN_LOOKUP_FAILED"))?
        .ok_or_else(|| runtime_error("AI_RUNTIME_PLUGIN_NOT_FOUND"))?;
    // 规格解析同时是信任判定：清单没声明、或不是一方签名的包，到这里就结束了。
    let spec = AiRuntimeSpec::from_record(&record).map_err(runtime_error)?;
    tracing::info!(
        event = "plugin_ai_runtime_invoked",
        plugin_id,
        operation = %request.operation,
        "plugin requested Host-managed AI runtime operation"
    );
    let budget = state.user_config.read().await.ai_runtime_budget_bytes;
    let service = state.ai_runtime.service(spec);
    let result: CommandResult<serde_json::Value> = match request.operation.as_str() {
        "runtime.status" => serialize(service.status(budget).await),
        "runtime.install" => {
            ensure_runtime_installable(crate::sac::current())?;
            let companion = read_companion(&state, &record, &service)?;
            serialize(
                service
                    .install(companion, budget)
                    .await
                    .map_err(runtime_error)?,
            )
        }
        // 模型由用户自管：打开目录让用户把下载好的文件放进去。
        "runtime.open_model_dir" => {
            let path = service.open_model_dir().map_err(runtime_error)?;
            Ok(serde_json::json!({ "path": path.to_string_lossy() }))
        }
        // 在系统浏览器打开模型下载页。只接受来源枚举名，URL 由宿主拼出。
        "runtime.open_model_source" => {
            let source = required_text(&input, "source")?;
            let url = service.open_model_source(source).map_err(runtime_error)?;
            Ok(serde_json::json!({ "url": url }))
        }
        // 可选的自动下载。来源同样只收枚举名，默认镜像：直连 huggingface.co 在
        // 部分链路上不可用，而这一步失败用户就得回到手动放置。
        "runtime.download_model" => {
            let source = input
                .get("source")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("mirror");
            serialize(
                service
                    .download_model(budget, source)
                    .await
                    .map_err(runtime_error)?,
            )
        }
        // 硬件探测：给配置页做 CPU/GPU 推荐。门槛取自插件声明，只读不改状态。
        "runtime.hardware" => serialize(crate::ai_runtime::hardware::probe(service.spec()).await),
        // 写入模式与设备偏好。远程令牌随本次调用一并落 OS keyring，之后永不回传。
        "runtime.save_config" => {
            let mode = required_text(&input, "mode")?;
            let device = required_text(&input, "device")?;
            let base_url = input
                .get("base_url")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let token = input
                .get("token")
                .and_then(serde_json::Value::as_str)
                .filter(|text| !text.trim().is_empty());
            service
                .save_config(mode, device, base_url, token)
                .map_err(runtime_error)?;
            serialize(service.status(budget).await)
        }
        // 清除远程凭据并回到本地模式。不碰本地运行时文件（那是 runtime.uninstall）。
        "runtime.clear_remote" => {
            service.clear_remote().map_err(runtime_error)?;
            serialize(service.status(budget).await)
        }
        "runtime.cancel" => Ok(serde_json::json!({ "cancelled": service.cancel().await })),
        "runtime.start" => {
            let companion = read_companion(&state, &record, &service)?;
            serialize(
                service
                    .start(&companion, budget)
                    .await
                    .map_err(runtime_error)?,
            )
        }
        "runtime.stop" => serialize(service.stop(budget).await.map_err(runtime_error)?),
        "runtime.uninstall" => serialize(service.uninstall(budget).await.map_err(runtime_error)?),
        "runtime.health" => service.health().await.map_err(runtime_error),
        // 只读：安装日志尾部。UI 仅在日志面板展开时调用，因此不进上下文快照，
        // 免得每 5s 变化一次的日志把 context.publish 的去重和限流打穿。
        "runtime.log_tail" => {
            let limit = input
                .get("limit")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(LOG_TAIL_DEFAULT)
                .clamp(1, crate::ai_runtime::progress::LOG_TAIL_LINES as u64);
            Ok(serde_json::json!({
                "lines": service.log_tail(limit as usize).await,
            }))
        }
        // 具名请求转发。字段集、超时、确认位全由插件清单声明，宿主不认识"合成"
        // 这件事本身。
        "runtime.request" => {
            let name = required_text(&input, "name")?.to_owned();
            let fields = input
                .get("fields")
                .cloned()
                .unwrap_or(serde_json::json!({}));
            let blobs = collect_blobs(&state, &request.instance_id, &service, &name, &input)?;
            let output = service
                .request(&name, &fields, blobs)
                .await
                .map_err(runtime_error)?;
            let headers = output.headers;
            match output.body {
                // 字节不进 IPC：落进 workspace blob，插件拿 id 自己去读。
                RequestBody::Blob(bytes) => {
                    let file_name = service
                        .spec()
                        .request(&name)
                        .and_then(|declaration| declaration.response.file_name.clone());
                    let blob = state
                        .plugin_workspace
                        .blob_import_bytes(&request.instance_id, &bytes, file_name.as_deref())
                        .map_err(runtime_workspace_error)?;
                    Ok(serde_json::json!({ "blob": blob, "headers": headers }))
                }
                RequestBody::Json(data) => Ok(serde_json::json!({
                    "data": data,
                    "headers": headers,
                })),
                RequestBody::Text(text) => Ok(serde_json::json!({
                    "text": text,
                    "headers": headers,
                })),
            }
        }
        _ => return Err(runtime_error("AI_RUNTIME_OPERATION_UNSUPPORTED")),
    };
    let result = result?;
    serde_json::to_string(&result)
        .map_err(|error| SerializableError::internal("AI_RUNTIME_SERIALIZE_FAILED", error))
}

/// 从插件包里读出 companion 脚本。
///
/// 必须走 `resource_path`：那条路径只认清单登记过、且哈希已在安装期校验过的文件。
/// 直接按文件名拼路径会让"随插件一起签名"这句话失效。
fn read_companion(
    state: &AppState,
    record: &PluginRecord,
    service: &AiRuntimeService,
) -> CommandResult<Vec<u8>> {
    let path = package_read::resource_path(
        record,
        service.spec().companion_resource_id(),
        COMPANION_MEDIA_TYPE,
    )
    .ok_or_else(|| runtime_error("AI_RUNTIME_COMPANION_INVALID"))?;
    package_read::read_declared_file(record, &state.plugin_dir(), &path, MAX_COMPANION_BYTES)
        .ok_or_else(|| runtime_error("AI_RUNTIME_COMPANION_INVALID"))
}

/// 按声明取二进制部件的字节。
///
/// blob 只能来自本实例的 workspace 存储（`blob_bytes_for_instance` 自带归属校验），
/// 插件递上来的是 id 而不是字节——转发通道不接受来路不明的内容。
fn collect_blobs(
    state: &AppState,
    instance_id: &str,
    service: &Arc<AiRuntimeService>,
    name: &str,
    input: &serde_json::Value,
) -> CommandResult<Vec<RequestBlob>> {
    let declaration = service
        .spec()
        .request(name)
        .ok_or_else(|| runtime_error(format!("AI_RUNTIME_REQUEST_UNKNOWN:{name}")))?;
    let blobs = input.get("blobs").cloned().unwrap_or(serde_json::json!({}));
    let mut resolved = Vec::new();
    for blob in &declaration.blobs {
        let Some(blob_id) = blobs.get(&blob.name).and_then(serde_json::Value::as_str) else {
            continue;
        };
        let (media_type, bytes) = state
            .plugin_workspace
            .blob_bytes_for_instance(instance_id, blob_id)
            .map_err(runtime_workspace_error)?;
        resolved.push(RequestBlob {
            name: blob.name.clone(),
            media_type,
            bytes,
        });
    }
    Ok(resolved)
}

fn serialize(value: impl serde::Serialize) -> CommandResult<serde_json::Value> {
    serde_json::to_value(value)
        .map_err(|error| SerializableError::internal("AI_RUNTIME_SERIALIZE_FAILED", error))
}

fn required_text<'a>(value: &'a serde_json::Value, key: &str) -> CommandResult<&'a str> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| runtime_error(format!("AI_RUNTIME_FIELD_REQUIRED:{key}")))
}

fn runtime_workspace_error(
    error: crate::plugin::workspace::PluginWorkspaceError,
) -> SerializableError {
    SerializableError::new("AI_RUNTIME_PERMISSION_DENIED", error.to_string())
}

fn runtime_error(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::new("AI_RUNTIME_FAILED", error.to_string())
}
