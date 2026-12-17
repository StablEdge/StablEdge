//! 宿主发给前端的手机随行事件 payload（事件名见 `ipc::constants::events::MOBILE_*`；宿主投影齐5
//! 的事件名与类型登记就放在这里：[`MOBILE_BRIDGE_NEEDS`]、[`BRIDGE_EVENTS_ALL`]、`register_specta_types`）。
use serde::Serialize;
use specta::Type;

/// `mobile_pair_request`：有手机拿着有效令牌来配对，等本机用户确认。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobilePairRequestPayload {
    pub request_id: String,
    pub name: String,
    pub model: String,
    pub os: String,
    /// 手机的地址（局域网 IP，或中转报来的公网 IP），供用户核对"是不是我手里这台"。
    pub address: String,
    /// 来源：`lan` 局域网直连 / `relay` 经中转。两条路走同一个确认框。
    pub via: String,
    /// 超过这个时刻（Unix 毫秒）未处理按拒绝。
    pub expires_at: i64,
}

/// `mobile_pair_resolved`：配对请求已了结（允许 / 拒绝 / 超时 / 手机断开），弹窗据此收起。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobilePairResolvedPayload {
    pub request_id: String,
    /// `accepted` / `rejected` / `timeout` / `failed`。
    pub outcome: String,
    pub device_id: Option<String>,
}

/// 中转控制连接对面板可见的状态（`mobile_relay_state` 事件 / `mobile_relay_state_get` 快照）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum MobileRelayState {
    /// 中转没在跑：总闸 / 开关关着，或监听器没开（没设备也没在出码）。
    #[default]
    Disabled,
    /// 正在注册 / 拨控制连接。
    Connecting,
    /// 控制连接已登记，手机可经中转连进来。
    Online,
    /// 暂时连不上或注册失败，按退避重试；`code` 说明原因。
    Backoff,
    /// 中转作废了本机 rv（`MOBILE_RELAY_REVOKED`），已停止；下次启用重新注册。
    Revoked,
    /// 已停止且不会自行恢复（地址非法、被顶替、签名失配、钥匙串不可用等）；`code` 说明原因。
    Error,
}

/// `mobile_relay_state`：中转状态变化。`code` 取自 `mobile::relay::codes`，只在 backoff / error 时给出。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Type)]
pub struct MobileRelayStatePayload {
    pub state: MobileRelayState,
    pub code: Option<String>,
}

/// `mobile_safety_key_request`：已配对手机第一次出示安全档签名公钥，等本机用户确认。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileSafetyKeyRequestPayload {
    pub request_id: String,
    pub device_id: String,
    pub device_name: String,
    pub model: String,
    /// 公钥 SHA-256 前 8 字节，大写十六进制 4 字符一组；手机上显示同一串供核对。
    pub fingerprint: String,
    /// 超过这个时刻（Unix 毫秒）未处理按拒绝。
    pub expires_at: i64,
}

/// `mobile_safety_key_resolved`：公钥登记已了结，确认框据此收起。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileSafetyKeyResolvedPayload {
    pub request_id: String,
    /// `accepted` / `rejected` / `timeout`。
    pub outcome: String,
}

/// `mobile_secret_resolved`：手机上填的密钥类卡片已由宿主写入（§6.22）。前端据此提交确认标记、
/// 把桌面卡片显示成「已在手机上填写」。**不含任何值**；`username` 只有账号密码卡才有，
/// 与桌面卡片回给 Agent 的用户名相同。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileSecretResolvedPayload {
    pub need_id: String,
    pub conversation_id: String,
    pub kind: super::secret_input_card::CardKind,
    /// `saved` / `deleted` / `granted`。
    pub outcome: String,
    /// 回给 Agent 的确认标记（`secret_env_saved` / `credential_saved` 等），与桌面卡片逐字一致。
    pub marker: String,
    pub username: Option<String>,
}

/// `mobile_colleague_confirmed`：手机确认了一张同事卡（同事三线接口 §6）。前端照桌面卡片同一条链路
/// 发送 / 派出，再用 `mobile_colleague_settle` 了结；`note` 只有转发卡、且手机给了留言时才有。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileColleagueConfirmedPayload {
    pub need_id: String,
    pub conversation_id: String,
    pub kind: super::colleague_confirm_card::MobileColleagueKind,
    pub note: Option<String>,
}

/// `mobile_inbound`：已鉴权设备发来的一条业务帧。前端处理完用 `mobile_ack` 回执。
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileInboundPayload {
    pub device_id: String,
    pub frame_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub body: serde_json::Value,
}

/// `mobile_bridge_needs`：宿主投影推给手机的待处理项变了（`MobileNeed` 原样），主窗口据此同步手机表单。
// 只服务于图形版窗口的投影，纯终端由 headless 投影负责。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileBridgeNeedsPayload {
    pub needs: Vec<serde_json::Value>,
}

/// 手机随行（宿主投影）：推给手机的待处理项变了，主窗口据此同步手机上打开的表单（齐5，
/// `docs/events.md`）。payload: `MobileBridgeNeedsPayload`（仅 `gui`），只发给主窗口。
pub const MOBILE_BRIDGE_NEEDS: &str = "mobile_bridge_needs";

/// codegen 枚举源：由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不重复登记）。
pub const BRIDGE_EVENTS_ALL: &[(&str, &str)] = &[("MOBILE_BRIDGE_NEEDS", MOBILE_BRIDGE_NEEDS)];

/// 命令签名带不出来、前端要用的宿主投影事件 payload，由 `codegen::ext_sources` 接入导出。
#[cfg(feature = "codegen")]
pub(crate) fn register_specta_types(
    builder: tauri_specta::Builder<tauri::Wry>,
) -> tauri_specta::Builder<tauri::Wry> {
    builder.typ::<MobileBridgeNeedsPayload>()
}

#[cfg(test)]
mod tests {
    #[test]
    fn bridge_event_names_are_snake_case_and_do_not_clash_with_events() {
        for &(name, value) in super::BRIDGE_EVENTS_ALL {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{name}: {value}"
            );
            let events = crate::ipc::constants::events::ALL;
            assert!(events.iter().all(|&(n, v)| n != name && v != value));
        }
    }
}
