//! GitHub 设备码登录（RFC 8628）的宿主侧轮询。
//!
//! - [`begin`] 申请设备码后在后台按 `interval` 轮询令牌端点：`authorization_pending` 继续，
//!   `slow_down` 间隔 +5 秒且之后一直沿用，`expired_token` / 本地到期 → `FORGE_OAUTH_EXPIRED`，
//!   `access_denied` → `FORGE_OAUTH_DENIED`，`device_flow_disabled` → `FORGE_NOT_SUPPORTED`；
//!   网络抖动不终止，继续到设备码有效期结束；
//! - 结果（含令牌）只留在本进程内存，前端 `forge_oauth_poll` 取走时才去校验身份并写 Keyring；
//! - 同一 StablEdge 用户作用域同时只保留一个登录：新的登录会取消旧的；[`cancel`] 立即停止轮询。

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use super::constants as oc;
use super::http::{self, DeviceCode, TokenGrant, TokenReply};
use crate::forge::codes;
use crate::forge::constants as c;
use crate::forge::types::{ForgeError, ForgeResult};

/// 一次登录的结果：令牌组与签发它的 client_id。
pub type Granted = (TokenGrant, String);

#[derive(Default)]
struct Shared {
    outcome: Option<ForgeResult<Granted>>,
    interval: u64,
}

struct Flow {
    user_scope: String,
    handle: crate::runtime::JoinHandle<()>,
    shared: Arc<Mutex<Shared>>,
}

static FLOWS: LazyLock<Mutex<HashMap<String, Flow>>> = LazyLock::new(Default::default);

fn flows() -> std::sync::MutexGuard<'static, HashMap<String, Flow>> {
    FLOWS.lock().unwrap_or_else(|e| e.into_inner())
}

fn not_found() -> ForgeError {
    ForgeError::new(
        codes::OAUTH_FLOW_NOT_FOUND,
        "这次登录已结束或已取消，请重新开始".into(),
    )
}

fn expired() -> ForgeError {
    ForgeError::new(codes::OAUTH_EXPIRED, "设备码已过期，请重新开始登录".into())
}

/// 轮询中的一次登录（返回给命令层，再转成前端结构）。
pub struct Started {
    pub flow_id: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// 申请设备码并开始后台轮询。
pub async fn begin(
    base: &str,
    client_id: &str,
    scope: &str,
    user_scope: &str,
) -> ForgeResult<Started> {
    let fields = [(oc::FIELD_CLIENT_ID, client_id), (oc::FIELD_SCOPE, scope)];
    let value = http::post_form(base, oc::DEVICE_CODE_PATH, &fields).await?;
    let code = http::parse_device_code(&value)?;
    let flow_id = uuid::Uuid::new_v4().to_string();
    let shared = Arc::new(Mutex::new(Shared {
        outcome: None,
        interval: code.interval,
    }));
    let started = Started {
        flow_id: flow_id.clone(),
        user_code: code.user_code.clone(),
        verification_uri: code.verification_uri.clone(),
        expires_in: code.expires_in,
        interval: code.interval,
    };
    let handle = crate::runtime::spawn_background(poll_loop(
        base.to_string(),
        client_id.to_string(),
        code,
        shared.clone(),
    ));
    let mut flows = flows();
    // 同一用户作用域只保留最新的一次登录。
    flows.retain(|_, flow| {
        let keep = flow.user_scope != user_scope;
        if !keep {
            flow.handle.abort();
        }
        keep
    });
    flows.insert(
        flow_id,
        Flow {
            user_scope: user_scope.to_string(),
            handle,
            shared,
        },
    );
    Ok(started)
}

fn finish(shared: &Mutex<Shared>, outcome: ForgeResult<Granted>) {
    if let Err(error) = &outcome {
        tracing::info!(target: c::LOG_TARGET, stage = "device_poll", code = error.code, "device flow ended");
    }
    shared.lock().unwrap_or_else(|e| e.into_inner()).outcome = Some(outcome);
}

async fn poll_loop(base: String, client_id: String, code: DeviceCode, shared: Arc<Mutex<Shared>>) {
    let deadline = tokio::time::Instant::now() + oc::SECOND * secs(code.expires_in);
    let mut interval = code.interval;
    let fields = [
        (oc::FIELD_CLIENT_ID, client_id.as_str()),
        (oc::FIELD_DEVICE_CODE, code.device_code.as_str()),
        (oc::FIELD_GRANT_TYPE, oc::GRANT_DEVICE_CODE),
    ];
    loop {
        tokio::time::sleep(oc::SECOND * secs(interval)).await;
        if tokio::time::Instant::now() >= deadline {
            return finish(&shared, Err(expired()));
        }
        let reply = http::post_form(&base, oc::TOKEN_PATH, &fields)
            .await
            .and_then(|value| http::parse_token_reply(&value));
        let error = match reply {
            Ok(TokenReply::Granted(grant)) => {
                return finish(&shared, Ok((grant, client_id.clone())))
            }
            Ok(TokenReply::Error(error)) => error,
            // 网络抖动：继续轮询，直到设备码有效期结束。
            Err(e) if e.retryable => continue,
            Err(e) => return finish(&shared, Err(e)),
        };
        let outcome = match error.as_str() {
            oc::ERR_AUTHORIZATION_PENDING => continue,
            oc::ERR_SLOW_DOWN => {
                interval += oc::SLOW_DOWN_STEP_SECS;
                shared.lock().unwrap_or_else(|e| e.into_inner()).interval = interval;
                continue;
            }
            oc::ERR_EXPIRED_TOKEN => expired(),
            oc::ERR_ACCESS_DENIED => {
                ForgeError::new(codes::OAUTH_DENIED, "你在 GitHub 上取消了授权".into())
            }
            oc::ERR_DEVICE_FLOW_DISABLED => ForgeError::new(
                codes::NOT_SUPPORTED,
                "GitHub 暂时不能用设备码登录，请改用个人令牌".into(),
            ),
            _ => ForgeError::new(codes::API_FAILED, "GitHub 登录接口返回异常".into()),
        };
        return finish(&shared, Err(outcome));
    }
}

fn secs(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// 取结果：还在等待时返回 `None`；结束（成功或失败）时取走结果并移除这次登录。
/// 用户作用域不一致（换了 StablEdge 账号）按「找不到」处理。
pub fn take(flow_id: &str, user_scope: &str) -> ForgeResult<Option<Granted>> {
    let mut flows = flows();
    let flow = flows
        .get(flow_id)
        .filter(|f| f.user_scope == user_scope)
        .ok_or_else(not_found)?;
    let outcome = flow
        .shared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .outcome
        .take();
    match outcome {
        None => Ok(None),
        Some(outcome) => {
            flows.remove(flow_id);
            outcome.map(Some)
        }
    }
}

/// 取消登录（停止轮询、丢弃结果）；不存在时幂等。
pub fn cancel(flow_id: &str, user_scope: &str) {
    let mut flows = flows();
    if flows
        .get(flow_id)
        .is_some_and(|f| f.user_scope == user_scope)
    {
        if let Some(flow) = flows.remove(flow_id) {
            flow.handle.abort();
        }
    }
}

/// 当前轮询间隔（秒），测试断言 `slow_down` 用。
#[cfg(test)]
pub fn interval_of(flow_id: &str) -> Option<u64> {
    flows()
        .get(flow_id)
        .map(|f| f.shared.lock().unwrap_or_else(|e| e.into_inner()).interval)
}
