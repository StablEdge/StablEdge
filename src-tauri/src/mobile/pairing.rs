//! 出一张配对二维码：开监听（与中转）、签一次性令牌、拼 v2 载荷和 v3 短码、渲染 SVG。
//!
//! 同一个令牌出两张码：面板默认显示短码（中转注册上了出 `m=rly`，否则 `m=lan`），
//! v2 码留给旧 App。从 `commands.rs` 挪出来，命令只留薄入口。
use serde::Serialize;
use specta::Type;

use super::flavor_view::display_name;
use super::listener_host::{ready, unavailable_error, ListenError};
use super::payload::{render_svg, PairingPayload, PROTOCOL_VERSION};
use super::payload_short::{prefix16, ShortPayload, ShortRelay, SHORT_MIN_APP};
use super::service::{app_id, ensure_listener, now_secs, SERVICE};
use crate::commands::error::{CommandResult, SerializableError};

pub(crate) const MOBILE_NO_LAN_ADDRESS: &str = "MOBILE_NO_LAN_ADDRESS";
pub(crate) const MOBILE_QR_RENDER: &str = "MOBILE_QR_RENDER";

#[derive(Debug, Clone, Serialize, Type)]
pub struct MobilePairingCode {
    pub uri: String,
    pub svg: String,
    /// Unix 秒。
    pub expires_at: i64,
    pub hosts: Vec<String>,
    pub port: u16,
    pub fingerprint: String,
    /// 本张码带了中转字段时的中转地址；局域网地址为空时面板显示它。
    pub relay_url: Option<String>,
    /// v3 短码（`m=rly` 或 `m=lan`，与 `uri` 同一个令牌）；只在指纹解不开时为空。
    pub short_uri: Option<String>,
    pub short_svg: Option<String>,
    /// 认短码的最低 App 营业版本，面板和终端提示「需要 App ≥ x」。
    pub short_min_app: String,
}

/// 出码（图形版面板与终端桥 `mobile.pairing.start` 同一份）。宿主还没就绪时回
/// `MOBILE_LISTENER_UNAVAILABLE`，什么都不动。
pub(super) async fn issue_code() -> CommandResult<MobilePairingCode> {
    if !ready() {
        return Err(unavailable_error());
    }
    let hosts = super::net::lan_hosts();
    let (port, fingerprint) = ensure_listener()
        .await
        .map_err(ListenError::into_command_error)?;
    // 首次注册最多等一小会儿：等不到先出局域网码，注册上后面板按 `mobile_relay_state` 换码。
    let relay_ready = super::relay_host::wait_for_qr().await;
    // 没有局域网地址也能出码，只要中转注册上了（v2 允许 `h` 为空）。
    if hosts.is_empty() && !relay_ready {
        return Err(SerializableError::new(
            MOBILE_NO_LAN_ADDRESS,
            "No LAN address found; connect this computer to Wi-Fi or Ethernet",
        ));
    }
    let issued = {
        let mut tokens = SERVICE.tokens.lock().unwrap_or_else(|e| e.into_inner());
        // 出不了短码就不认令牌前缀（B1 文档 §6）。上面已保证有局域网地址或中转。
        if prefix16(&fingerprint).is_some() {
            tokens.issue_short(now_secs())
        } else {
            tokens.issue(now_secs())
        }
    };
    let (relay, noise_key) = super::relay_host::qr_fields(issued.expires_at);
    // 中转字段和 `k` 都齐才出 `m=rly`；中转还没注册上先出 `m=lan`，注册上后面板换码。
    let short_relay = relay.as_ref().zip(noise_key.as_deref());
    let short_uri = ShortPayload::new(
        &hosts,
        port,
        &fingerprint,
        &issued.short_token,
        issued.expires_at,
        short_relay.map(|(fields, key)| ShortRelay::of(fields, key)),
    )
    .map(|short| short.to_uri());
    let short_svg = short_uri.as_deref().map(render_svg).transpose();
    let short_svg =
        short_svg.map_err(|error| SerializableError::internal(MOBILE_QR_RENDER, error))?;
    let relay_url = relay.as_ref().map(|relay| relay.url.clone());
    let payload = PairingPayload {
        version: PROTOCOL_VERSION,
        app_id: app_id(),
        hosts: hosts.clone(),
        port,
        fingerprint: fingerprint.clone(),
        token: issued.token,
        expires_at: issued.expires_at,
        computer_name: display_name(),
        relay,
        noise_key,
    };
    let uri = payload.to_uri();
    let svg =
        render_svg(&uri).map_err(|error| SerializableError::internal(MOBILE_QR_RENDER, error))?;
    Ok(MobilePairingCode {
        uri,
        svg,
        expires_at: issued.expires_at,
        hosts,
        port,
        fingerprint,
        relay_url,
        short_uri,
        short_svg,
        short_min_app: SHORT_MIN_APP.to_owned(),
    })
}
