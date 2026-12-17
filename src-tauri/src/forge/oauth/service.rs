//! 代码托管设备码登录的服务层（方案 C O1，对齐稿 v2 §9.5）：图形版命令与终端桥都调这里。
//!
//! - [`start_device`]：图形版「设备码登录」（平台、主机由设置页给）；
//! - [`start`]：终端 `forge.oauth.start`。`host` 可选：不给就用宿主配置里第一个开放设备码登录的
//!   主机（[`super::device_targets`]，这里不写任何一家平台）；一家都没有时 [`StartError::NoDefault`]。
//!   之后在后台每秒取一次结果，完成时与图形版一样在账号写锁下写 Keyring，了结经 `done` 报出；
//! - [`status`]：图形版 `forge_oauth_poll`（查一次；完成时校验并保存）；
//! - [`cancel`]：停止轮询，不存在时幂等。
//!
//! 令牌只在宿主内存与 Keyring 之间流转；终端拿到的只有验证地址、user_code 与倒计时。

use std::time::Duration;

use super::{ForgeOAuthPoll, ForgeOAuthStart};
use crate::commands::error::SerializableError;
use crate::commands::forge::{map, store};
use crate::commands::scope_guard::account_write_guard;
use crate::forge::types::ForgePlatform;
use crate::host::oauth_flow::{
    expires_at_ms, flow_channel, FlowFailure, FlowNotifier, FlowStarted,
};
use crate::state::{AccountScopeToken, AppState};

pub type ServiceResult<T> = Result<T, SerializableError>;

const OP_POLL: &str = "forge_oauth_poll";
/// 终端发起的登录多久取一次结果（只读本进程内存；向平台轮询仍按平台给的间隔）。
const CHECK_EVERY: Duration = Duration::from_secs(1);

/// 终端发起失败。
#[derive(Debug)]
pub enum StartError {
    /// 没给 `host`，宿主配置里也没有开放设备码登录的托管平台。
    NoDefault,
    /// 宿主原来的错误（`FORGE_NOT_SUPPORTED`、主机不合法、网络等）。
    Host(SerializableError),
}

/// 终端发起成功：流程信息，加上实际用的主机（`host` 没给时是默认的那个）。
pub struct ForgeFlowStarted {
    pub flow: FlowStarted,
    pub host: String,
}

/// 图形版发起：申请设备码并开始后台轮询。
pub async fn start_device(
    state: &AppState,
    platform: ForgePlatform,
    host: &str,
) -> ServiceResult<ForgeOAuthStart> {
    super::start(&store(state), platform, host)
        .await
        .map_err(map)
}

/// 终端发起。`token` 是发起时签的账号作用域令牌：完成时用它拿账号写锁，中途切了账号就保存失败。
pub async fn start(
    state: &'static AppState,
    host: Option<&str>,
    token: AccountScopeToken,
) -> Result<ForgeFlowStarted, StartError> {
    let (platform, host) = match host.map(str::trim).filter(|host| !host.is_empty()) {
        Some(host) => {
            let platform =
                super::device_platform_for(host).map_err(|error| StartError::Host(map(error)))?;
            (platform, host.to_owned())
        }
        None => {
            let (platform, host) = super::device_targets()
                .next()
                .ok_or(StartError::NoDefault)?;
            (platform, host.to_owned())
        }
    };
    let begun = start_device(state, platform, &host)
        .await
        .map_err(StartError::Host)?;
    let (notifier, done) = flow_channel();
    crate::runtime::spawn_background(wait_until_done(
        state,
        token,
        begun.flow_id.clone(),
        notifier,
    ));
    let flow = FlowStarted {
        flow_id: begun.flow_id,
        url: begun.verification_url,
        redirect_uri: None,
        user_code: begun.user_code,
        expires_at_ms: expires_at_ms(Duration::from_secs(begun.expires_in.into())),
        interval_secs: Some(begun.interval),
        browser_opened: false,
        manual_paste: false,
        done,
    };
    Ok(ForgeFlowStarted { flow, host })
}

/// 终端发起的登录：等到完成（已保存）、失败或被取消（取消后报 `FORGE_OAUTH_FLOW_NOT_FOUND`）。
async fn wait_until_done(
    state: &'static AppState,
    token: AccountScopeToken,
    flow_id: String,
    notifier: FlowNotifier,
) {
    loop {
        tokio::time::sleep(CHECK_EVERY).await;
        match status(state, &token, &flow_id).await {
            Ok(poll) if !poll.completed => continue,
            Ok(_) => return notifier.notify(Ok(())),
            Err(error) => return notifier.notify(Err(FlowFailure::new(error.code))),
        }
    }
}

/// 查一次：还在等返回 `completed = false`；完成时校验令牌、在账号写锁下写 Keyring 并返回账号。
pub async fn status(
    state: &AppState,
    scope_token: &AccountScopeToken,
    flow_id: &str,
) -> ServiceResult<ForgeOAuthPoll> {
    let store = store(state);
    let Some((account, secret)) = super::poll(&store, flow_id).await.map_err(map)? else {
        return Ok(ForgeOAuthPoll {
            completed: false,
            account: None,
        });
    };
    let _scope_guard = account_write_guard(state, scope_token, OP_POLL).await?;
    store.save_secret(account.clone(), &secret).map_err(map)?;
    Ok(ForgeOAuthPoll {
        completed: true,
        account: Some(account),
    })
}

/// 取消（停止后台轮询）；已结束或不存在时幂等。
pub fn cancel(state: &AppState, flow_id: &str) {
    super::cancel(&store(state), flow_id);
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_default_target_comes_from_the_device_login_configuration() {
        let targets: Vec<_> = super::super::device_targets().collect();
        for (platform, host) in &targets {
            assert!(super::super::device_client_id(*platform).is_some());
            assert_eq!(
                super::super::device_platform_for(host).ok(),
                Some(*platform)
            );
        }
        let error = super::super::device_platform_for("git.example.internal").unwrap_err();
        assert_eq!(error.code, crate::forge::codes::NOT_SUPPORTED);
    }
}
