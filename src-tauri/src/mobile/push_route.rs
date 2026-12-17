//! 推送分发：按设备选路（relay-service.md §5.3、§6.2）。
//!
//! * 手机交过中转句柄（`device.push_token{push_id, push_secret, relay_url, env, kv}`）→ 端到端加密后
//!   `POST /v1/push/send`，不需要 .p8；
//! * 否则沿用桌面直连 APNs（[`super::push`]，需导入 .p8），载荷与以前完全一致，kind 不参与。
//!
//! 410 `handle_gone`：删本地句柄、记进 `push_gone`（推送不可用），不再给它发，等手机重发 token。
//! 同一句柄连续 3 次 `bad_signature`（`relay::push_streak`）也报 `Gone`，走同一条 [`mark_gone`]。
//!
//! 中转白名单只有 `DEFAULT_RELAY_URL`（用户 11-09 定：不再支持自定义中转）：收 token 时拒收别的地址，
//! 发送时对升级前已存的旧句柄再判一次。
//!
//! 触发方：图形版是前端（`mobile_notify` / `mobile_push_test` 命令）；纯终端宿主是宿主侧的提醒事件
//! （`crate::host::attention` → [`super::push_watch`]）。
use super::devices::{CompanionFile, RelayPushHandle};
use super::flavor_view::{direct_apns, labeled};
use super::protocol::Frame;
use super::push::{self, MobilePushResult};
use super::push_revoke::{spawn_revoke, Replaced};
use super::relay::allowlist::{log_host, relay_allowed, RELAY_NOT_ALLOWED};
use super::relay::codes::{MOBILE_RELAY_PUSH_FAILED, MOBILE_RELAY_PUSH_GONE};
use super::relay::constants::DEFAULT_RELAY_URL;
use super::relay::dial::Endpoint;
use super::relay::notify_crypto::{collapse_id, encrypt_notice, Notice};
use super::relay::push_constants::{
    ENV_PRODUCTION, ENV_SANDBOX, FIELD_ENV, FIELD_KV, FIELD_PUSH_ID, FIELD_PUSH_SECRET,
    FIELD_RELAY_URL, PUSH_ID_LEN, PUSH_ID_PREFIX, REVOKE_REASON_TOKEN_CHANGED,
};
use super::relay::push_send::{send, SendContent, SendOutcome};
use super::relay::register::http_client;
use super::relay::sign::{decode_key, mask};
use super::service::{companion_path, emit_devices_changed, now_ms, vault, SERVICE};
use super::vault::{SecretBundle, SecretVault};

/// 一台走中转的设备：句柄、push_secret、设备密钥（派生 notify_key 用），以及它认不认得收件类 kind。
struct RelayRoute {
    device_id: String,
    handle: RelayPushHandle,
    push_secret: String,
    device_secret: String,
    inbox: bool,
}

fn relay_routes(file: &CompanionFile, bundle: &SecretBundle) -> Vec<RelayRoute> {
    file.relay_push
        .iter()
        .filter(|(device_id, _)| file.device(device_id).is_some())
        .filter_map(|(device_id, handle)| {
            Some(RelayRoute {
                device_id: device_id.clone(),
                handle: handle.clone(),
                push_secret: bundle.push_secrets.get(device_id)?.clone(),
                device_secret: bundle.devices.get(device_id)?.clone(),
                inbox: super::inbox_caps::declared(file, device_id),
            })
        })
        .collect()
}

/// 按设备选路发一条通知。`skip_online` 时跳过当前连着的（它们已经收到帧）。
/// 没有任何中转句柄时行为与 [`push::notify`] 完全相同（含没导入 .p8 时的 `Err("no_key")`）；
/// 能力位 `MOBILE_DIRECT_APNS` 关（Me）时只走中转，不碰直连。
pub(super) async fn dispatch(
    notice: &Notice,
    skip_online: bool,
) -> Result<Vec<MobilePushResult>, String> {
    // 形态标签（Me 的标题前缀与 `app_id`）在这里统一加：前端与宿主 `push_watch` 两条触发路都经过这里。
    let labeled = labeled(notice);
    let notice = &labeled;
    let file = CompanionFile::load(&companion_path());
    let bundle = vault().load()?;
    let routes = relay_routes(&file, &bundle);
    let online = if skip_online {
        SERVICE.online_ids()
    } else {
        Vec::new()
    };
    // 走中转的设备不再直连 APNs：同一条通知不发两遍。
    let mut skip: Vec<String> = routes.iter().map(|r| r.device_id.clone()).collect();
    skip.extend(online.iter().cloned());
    // 直连 APNs 是明文经过 Apple：收件类强制按 source 档，只留标题；自测路径不带合并标识（D9）。
    let direct_body = if notice.kind.is_inbox() {
        ""
    } else {
        notice.body.as_str()
    };
    let apns = push::payload(
        &notice.title,
        direct_body,
        notice.conversation_id.as_deref(),
    );
    if routes.is_empty() {
        return direct_apns(&apns, &skip).await;
    }
    let client = http_client();
    let mut results = Vec::new();
    let mut gone = Vec::new();
    for route in routes.iter().filter(|r| !online.contains(&r.device_id)) {
        let outcome = send_via_relay(&client, route, notice, &[DEFAULT_RELAY_URL]).await;
        tracing::info!(device_id = %route.device_id, ?outcome, "mobile push via relay");
        if outcome == SendOutcome::Gone {
            gone.push(route.device_id.clone());
        }
        results.push(MobilePushResult {
            device_id: route.device_id.clone(),
            ok: outcome == SendOutcome::Sent,
            reason: match outcome {
                SendOutcome::Sent => None,
                SendOutcome::Gone => Some(MOBILE_RELAY_PUSH_GONE.to_owned()),
                SendOutcome::Dropped(_) => Some(MOBILE_RELAY_PUSH_FAILED.to_owned()),
            },
        });
    }
    if !gone.is_empty() {
        mark_gone(&gone).await;
    }
    // 其余设备照旧直连 APNs；没导入 .p8 只是这部分发不了，不影响中转的结果。
    if let Ok(direct) = direct_apns(&apns, &skip).await {
        results.extend(direct);
    }
    Ok(results)
}

/// `allowed` 是中转白名单（生产只传 `&[DEFAULT_RELAY_URL]`）：升级前存下的句柄可能指向别的中转，不发。
async fn send_via_relay(
    client: &reqwest::Client,
    route: &RelayRoute,
    notice: &Notice,
    allowed: &[&str],
) -> SendOutcome {
    let push_id = &route.handle.push_id;
    if !relay_allowed(&route.handle.relay_url, allowed) {
        let host = log_host(&route.handle.relay_url);
        tracing::warn!(handle = %mask(push_id), %host, "mobile push dropped: relay not allowed");
        return SendOutcome::Dropped(RELAY_NOT_ALLOWED.to_owned());
    }
    // 收件类发给没声明 `inbox` 的旧 App 时降级为 other（D9）：send、AAD、明文里的 kind 一致。
    let kind = notice.kind.for_device(route.inbox);
    let downgraded = (kind != notice.kind).then(|| Notice {
        kind,
        ..notice.clone()
    });
    let notice = downgraded.as_ref().unwrap_or(notice);
    let sealed = encrypt_notice(
        &route.device_id,
        &route.device_secret,
        push_id,
        notice,
        now_ms(),
    );
    // 同组后一条在手机上覆盖前一条（D9）；旧中转忽略这个字段，只是不合并。
    let collapse = notice
        .group
        .as_deref()
        .and_then(|group| collapse_id(&route.device_id, &route.device_secret, group));
    match sealed {
        Ok(ciphertext) => {
            let content = SendContent {
                kind: notice.kind,
                ciphertext: &ciphertext,
                collapse: collapse.as_deref(),
            };
            let base = &route.handle.relay_url;
            send(client, base, push_id, &route.push_secret, content).await
        }
        Err(error) => {
            tracing::warn!(handle = %mask(push_id), %error, "mobile push not encrypted");
            SendOutcome::Dropped(error.to_string())
        }
    }
}

/// 410：删句柄与 push_secret，标记推送不可用。
async fn mark_gone(device_ids: &[String]) {
    {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        for device_id in device_ids {
            file.relay_push.remove(device_id);
            file.push_gone.insert(device_id.clone());
        }
        let vault = vault();
        let cleared = vault.load().and_then(|mut bundle| {
            bundle.push_secrets.retain(|id, _| !device_ids.contains(id));
            vault.store(&bundle)
        });
        if let Err(error) = cleared {
            tracing::warn!(%error, "mobile push: gone handle secret not cleared");
        }
        if let Err(error) = file.save(&path) {
            tracing::warn!(%error, "mobile push: gone handle not saved");
        }
    }
    emit_devices_changed();
}

/// 解析 `device.push_token` 的中转格式；任一字段不合规、或中转不在白名单，就整条拒收。
pub(super) fn parse_relay_token(body: &serde_json::Value) -> Option<(RelayPushHandle, String)> {
    let push_id = body[FIELD_PUSH_ID].as_str()?;
    let secret = body[FIELD_PUSH_SECRET].as_str()?;
    let relay_url = body[FIELD_RELAY_URL].as_str()?.trim().trim_end_matches('/');
    let env = body[FIELD_ENV].as_str()?;
    let kv = u32::try_from(body[FIELD_KV].as_u64()?).ok()?;
    let id_ok = push_id.len() == PUSH_ID_LEN && push_id.starts_with(PUSH_ID_PREFIX);
    let env_ok = env == ENV_SANDBOX || env == ENV_PRODUCTION;
    let url_ok = Endpoint::parse(relay_url).is_some();
    if !(id_ok && env_ok && url_ok) || decode_key(secret).is_none() {
        return None;
    }
    if !relay_allowed(relay_url, &[DEFAULT_RELAY_URL]) {
        let host = log_host(relay_url);
        tracing::warn!(%host, "mobile companion relay push handle: relay not allowed");
        return None;
    }
    let handle = RelayPushHandle {
        push_id: push_id.to_owned(),
        relay_url: relay_url.to_owned(),
        env: env.to_owned(),
        kv,
    };
    Some((handle, secret.to_owned()))
}

/// `device.push_token`：带 `push_id` 是中转句柄，否则按旧格式（APNs token）交给 [`push`]。
pub(super) async fn on_token_frame(device_id: &str, frame: &Frame) -> bool {
    if frame.body.get(FIELD_PUSH_ID).is_none() {
        return push::on_token_frame(device_id, frame).await;
    }
    let Some((handle, secret)) = parse_relay_token(&frame.body) else {
        tracing::warn!(device_id, "mobile companion relay push handle rejected");
        return true;
    };
    match store_handle(device_id, handle, secret).await {
        Ok(Some(replaced)) => {
            spawn_revoke(replaced, REVOKE_REASON_TOKEN_CHANGED);
            emit_devices_changed();
        }
        Ok(None) => {}
        Err(error) => {
            tracing::warn!(device_id, %error, "mobile companion relay push handle not saved")
        }
    }
    true
}

/// 存新句柄；返回 `Some` 表示有变化，内含需要作废的旧句柄（同一句柄重报则为空作废）。
async fn store_handle(
    device_id: &str,
    handle: RelayPushHandle,
    secret: String,
) -> Result<Option<Option<Replaced>>, String> {
    let _guard = SERVICE.ledger_lock.lock().await;
    let path = companion_path();
    let mut file = CompanionFile::load(&path);
    if file.device(device_id).is_none() {
        return Ok(None);
    }
    let vault = vault();
    let mut bundle = vault.load()?;
    let previous = file.relay_push.get(device_id).cloned();
    if previous.as_ref() == Some(&handle) && bundle.push_secrets.get(device_id) == Some(&secret) {
        return Ok(None);
    }
    let old_secret = bundle.push_secrets.insert(device_id.to_owned(), secret);
    vault.store(&bundle)?;
    file.relay_push.insert(device_id.to_owned(), handle.clone());
    file.push_gone.remove(device_id);
    file.save(&path).map_err(|error| error.to_string())?;
    tracing::info!(device_id, handle = %mask(&handle.push_id), env = %handle.env, "mobile relay push handle stored");
    let replaced = previous
        .filter(|old| old.push_id != handle.push_id)
        .zip(old_secret);
    Ok(Some(replaced))
}

// 摘下 / 作废句柄（`detach`、`spawn_revoke`、`revoke_on_unpair`）在 `push_revoke.rs`，纯终端宿主也编。

#[cfg(test)]
#[path = "push_route_tests.rs"]
mod tests;
