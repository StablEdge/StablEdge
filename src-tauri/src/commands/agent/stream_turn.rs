//! `agent_send_message` 发流前的每轮请求组装：插件绑定校验、宿主权威字段
//! （安全确认、团队 / CI/CD / 主从 / 提问适用条件、创作模式、最近编辑）、
//! 用量分段与分叉缓存亲和。从 `stream.rs` 原样搬出，行为不变。定时轮先核对认领、改用登记的权限档
//! （`schedule_turn::authorize`）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage::thread_fork::fork_cache_affinity;
use crate::commands::team_store::resolve_team_turn;
use crate::state::AppState;

use super::activation::append_activation_bindings;
use super::helpers::agent_step_err;
use super::request::{
    enterprise_context_for, require_real_model_key, PluginBindingKind, SendMessageRequest,
    SidecarCacheAffinity,
};

pub(super) async fn prepare_turn_request(
    state: &AppState,
    request: &mut SendMessageRequest,
) -> CommandResult<()> {
    const OP: &str = "agent_send_message";

    // 用户亲自发起（GUI 发送、终端 `turn.send`）：推送被挤下线后的重连时机之一，只发信号不等待。
    if request.is_user_turn() {
        crate::team_sync::on_user_turn(state.credential_broker.clone());
    }
    require_real_model_key(request.model_key.as_deref())?;
    // 插件来源先核：拒绝时不能已经认领了定时运行（`authorize` 有副作用）。
    super::plugin_origin::admit_plugin_origin(state, request).await?;
    super::schedule_turn::authorize(state, request).await?;
    for binding in request.plugin_bindings.as_deref().unwrap_or_default() {
        if binding.kind != PluginBindingKind::Surface {
            return Err(SerializableError::new(
                "PLUGIN_WORKSPACE_BINDING_INVALID",
                "Activation binding 只能由宿主签发",
            ));
        }
        let workspace_id = binding.workspace_id.as_deref().ok_or_else(|| {
            SerializableError::new(
                "PLUGIN_WORKSPACE_BINDING_INVALID",
                "Surface binding 缺少 workspace_id",
            )
        })?;
        let snapshot_version = binding.snapshot_version.ok_or_else(|| {
            SerializableError::new(
                "PLUGIN_WORKSPACE_BINDING_INVALID",
                "Surface binding 缺少 snapshot_version",
            )
        })?;
        state
            .plugin_workspace
            .validate_agent_binding(
                &binding.instance_id,
                &binding.plugin_id,
                workspace_id,
                snapshot_version,
                &binding.skill_name,
            )
            .map_err(|error| {
                SerializableError::new("PLUGIN_WORKSPACE_BINDING_INVALID", error.to_string())
            })?;
        let installed = state
            .plugin_manager
            .registry()
            .get(&binding.plugin_id)
            .map_err(|_| {
                SerializableError::new("PLUGIN_WORKSPACE_BINDING_INVALID", "插件注册信息不可用")
            })?
            .ok_or_else(|| {
                SerializableError::new("PLUGIN_WORKSPACE_BINDING_INVALID", "插件未安装")
            })?;
        if installed.manifest.version != binding.plugin_version {
            return Err(SerializableError::new(
                "PLUGIN_WORKSPACE_BINDING_INVALID",
                "插件版本与活动工作区不一致",
            ));
        }
    }
    append_activation_bindings(state, request).await?;
    request.safety_confirmation =
        crate::thread_safety::plugin_guard::request_safety(state, request).await;
    if let Some(team) = &request.team {
        let (thread_id, direct) = (request.thread_id.clone(), team.direct_member_ids.clone());
        request.team_context = Some(resolve_team_turn(state.user_root(), thread_id, direct).await?);
    }
    request.cicd_context =
        crate::commands::cicd_context::turn_context(state, &request.thread_id).await;
    request.thread_links =
        crate::commands::thread_link::turn_context(state, &request.thread_id).await;
    request.question_scope = crate::thread_question::scope::question_scope_for_request(
        state.user_root(),
        request.thread_id.clone(),
    )
    .await;
    // 创作模式是 Host 权威配置；覆盖任何前端输入，避免关闭后仍向模型暴露
    // plugin_pack，或被调用方伪造为开启。不开放插件的平台上一律当关（见 `plugin::availability`）。
    let studio_enabled = state.user_config.read().await.plugin_studio_enabled;
    request.plugin_studio_enabled = Some(studio_enabled && crate::plugin::availability::open());
    request.recent_edits = Some(crate::recent_edits::snapshot());
    // 宿主能力每轮现探（会枚举显示器、连显示 socket，放阻塞线程池）；前端传不进来。
    request.host_capabilities = Some(crate::host::capabilities::current_async().await);
    // 账号层能力同样每轮按凭据会话现判：个人身份下 sidecar 隐藏企业专属工具（Q-305）。
    let session = state.credential_broker.snapshot().await;
    let company = session
        .as_ref()
        .map(|snapshot| snapshot.company_uuid.as_str());
    request.enterprise_context = Some(enterprise_context_for(company));

    let mode_signature = request.canonical_mode_signature().to_owned();
    let (user_root, thread_id) = (state.user_root(), request.thread_id.clone());
    let (requested_segment, signature) = (request.usage_segment_id.clone(), mode_signature.clone());
    let request_cache_epoch = request.cache_epoch.unwrap_or(1);
    // 开库与用量段写入可能等锁、退避，放到阻塞线程，不占 async 工作线程。
    let (usage_segment_id, affinity) = tokio::task::spawn_blocking(move || {
        let fallback_segment_id = format!("usage-segment-{}", uuid::Uuid::new_v4());
        let usage_conn = crate::storage::db::open_user_db(&user_root)
            .map_err(|e| agent_step_err(OP, "open_usage_segment_db", e))?;
        let segment = crate::storage::db::user_schema::resolve_thread_usage_segment(
            &usage_conn,
            &thread_id,
            requested_segment.as_deref(),
            &signature,
            &fallback_segment_id,
        )
        .map_err(|e| agent_step_err(OP, "persist_usage_segment", e))?;
        let affinity = fork_cache_affinity(&usage_conn, &thread_id, request_cache_epoch);
        Ok::<_, SerializableError>((segment, affinity))
    })
    .await
    .map_err(|e| agent_step_err(OP, "usage_segment_task", e))??;
    request.mode_signature = mode_signature;
    request.usage_segment_id = Some(usage_segment_id);
    request.cache_affinity = match affinity {
        Ok(found) => found.map(|(conversation_id, cache_epoch)| SidecarCacheAffinity {
            conversation_id,
            cache_epoch,
        }),
        Err(e) => {
            tracing::warn!(op = OP, error = %e, "fork cache affinity lookup failed");
            None
        }
    };
    Ok(())
}
