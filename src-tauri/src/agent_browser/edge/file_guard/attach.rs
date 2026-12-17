//! 新附加 target 的守卫装配：Fetch → 递归自动附加 → 放行。任何一步失败都不放行。

use super::super::super::backend::BackendResult;
use super::super::super::file_access::codes::RECURSIVE_ATTACH_TYPES;
use super::super::cdp::{CdpClient, GuardEvent};
use super::{auto_attach_params, fetch_enable_params, ArmState, GuardContext};
use serde_json::{json, Value};
use std::sync::Arc;

/// `Target.attachedToTarget` 里守卫关心的字段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct AttachInfo {
    pub session_id: String,
    pub target_id: String,
    pub target_type: String,
    pub waiting: bool,
}

impl AttachInfo {
    pub(super) fn parse(params: &Value) -> Option<Self> {
        let info = params.get("targetInfo")?;
        Some(Self {
            session_id: params.get("sessionId")?.as_str()?.to_string(),
            target_id: info.get("targetId")?.as_str()?.to_string(),
            target_type: info
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            waiting: params
                .get("waitingForDebugger")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }
}

/// 给新 target 挂守卫；失败时标记并关掉它。
pub(super) async fn arm(cdp: Arc<CdpClient>, context: Arc<GuardContext>, event: GuardEvent) {
    let Some(info) = AttachInfo::parse(&event.params) else {
        // 连会话 id 都解析不出来就无从放行，target 保持停住，等同拒绝。
        tracing::warn!(
            target: "stabledge::agent_browser",
            "file guard: malformed attachedToTarget event; target stays paused"
        );
        return;
    };
    match enable(&cdp, &info).await {
        Ok(()) => context
            .arms
            .mark(&info.target_id, ArmState::Armed(info.session_id.clone())),
        Err(error) => {
            tracing::warn!(
                target: "stabledge::agent_browser",
                target_type = %info.target_type,
                %error,
                "file guard: arming failed; closing the target"
            );
            context.arms.mark(&info.target_id, ArmState::Failed);
            let _ = cdp
                .send(
                    "Target.closeTarget",
                    json!({ "targetId": info.target_id }),
                    None,
                )
                .await;
        }
    }
}

async fn enable(cdp: &CdpClient, info: &AttachInfo) -> BackendResult<()> {
    let session = Some(info.session_id.as_str());
    cdp.send("Fetch.enable", fetch_enable_params(), session)
        .await?;
    if RECURSIVE_ATTACH_TYPES.contains(&info.target_type.as_str()) {
        cdp.send("Target.setAutoAttach", auto_attach_params(), session)
            .await?;
    }
    // 只有确实停在调试器上的 target 才需要放行；已在运行的（启动前就存在的扩展页等）
    // 发这条会报错，反而被误判成失败。
    if info.waiting {
        cdp.send("Runtime.runIfWaitingForDebugger", json!({}), session)
            .await?;
    }
    Ok(())
}
