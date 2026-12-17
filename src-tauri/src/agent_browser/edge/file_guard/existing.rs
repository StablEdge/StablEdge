//! 启动前就已存在的 target：Edge 自带的初始标签、内置扩展的后台页 / worker。
//!
//! 浏览器级自动附加会把它们以 `waitingForDebugger=false` 附加上来（Edge 157 实测），
//! [`super::attach`] 照样给它们挂 Fetch。这里等到每一个都有结论（挂好，或挂不上已被关掉）
//! 才算守卫就绪；到时限仍没结论、却还存在的 target 一律关掉，关不掉就整个会话启动失败。
//! 会话在守卫就绪前不登记，所以宿主的任何导航都排在这之后。

use super::super::super::backend::BackendResult;
use super::super::cdp::CdpClient;
use super::{guard_unavailable, ArmTable};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::time::Instant;

/// 等启动前已存在的 target 全部挂好守卫；到 `timeout` 仍未挂好的关掉。
pub(super) async fn settle(
    cdp: &CdpClient,
    arms: &ArmTable,
    timeout: Duration,
) -> BackendResult<()> {
    let deadline = Instant::now() + timeout;
    let mut unsettled = Vec::new();
    for target_id in target_ids(cdp).await? {
        if arms.wait_settled(&target_id, deadline).await.is_none() {
            unsettled.push(target_id);
        }
    }
    if unsettled.is_empty() {
        return Ok(());
    }
    // 等待期间自己退出的（worker 空闲停止等）已不可能再加载什么，只关仍然在的。
    let alive = target_ids(cdp).await?;
    for target_id in unsettled.iter().filter(|id| alive.contains(id)) {
        cdp.send("Target.closeTarget", json!({ "targetId": target_id }), None)
            .await
            .map_err(|error| {
                guard_unavailable(&format!(
                    "pre-existing target was not armed and could not be closed: {error}"
                ))
            })?;
        tracing::warn!(
            target: "stabledge::agent_browser",
            "file guard: closed a pre-existing target that was not armed in time"
        );
    }
    Ok(())
}

/// 当前全部 target 的 id；列不出来就无从确认是否都挂好，按守卫不可用处理。
async fn target_ids(cdp: &CdpClient) -> BackendResult<Vec<String>> {
    let reply = cdp
        .send("Target.getTargets", json!({}), None)
        .await
        .map_err(|error| guard_unavailable(&format!("listing targets failed: {error}")))?;
    let infos = reply
        .get("targetInfos")
        .and_then(Value::as_array)
        .ok_or_else(|| guard_unavailable("Target.getTargets returned no targetInfos"))?;
    Ok(infos
        .iter()
        .filter_map(|info| info.get("targetId").and_then(Value::as_str))
        .map(str::to_string)
        .collect())
}
