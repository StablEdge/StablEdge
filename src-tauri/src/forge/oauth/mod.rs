//! OAuth 登录：GitHub 设备码（Q335）与设备码令牌的刷新。
//!
//! - 只对 github.com 开放，用 StablEdge 组织的公开 client_id（[`constants::GITHUB_DEVICE_CLIENT_ID`]），
//!   不内置、不发送 client secret；GitHub Enterprise Server 与 GitLab（client_id 留空）返回
//!   `FORGE_NOT_SUPPORTED`，前端据此改走预填好的个人令牌创建页；
//! - 流程：[`start`] 申请设备码并开始后台轮询 → 前端显示 user_code 与验证地址 → 前端定时 [`poll`]，
//!   完成时用拿到的令牌按个人令牌同样的规则校验身份与权限范围（`verify_account`），
//!   命令层再在账号写锁下写 Keyring（带 refresh_token 时整组写成信封，见 `secret_slot`）；
//! - 令牌只在本进程内存与 Keyring 之间流转，不进返回值、事件、日志与错误消息；
//! - [`service`]：图形版命令与终端桥共用的服务层（方案 C O1）。

pub mod constants;
pub mod device;
pub mod http;
pub mod refresh;
pub mod service;

use super::accounts::{normalize_host, verify_account, AccountAddInput};
use super::codes;
use super::constants::GITHUB_PUBLIC_HOST;
use super::secret_slot::SlotSecret;
use super::store::AccountStore;
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgeError, ForgePlatform, ForgeResult};

const NOT_SUPPORTED_MESSAGE: &str = "该平台暂不支持设备码登录，请使用个人访问令牌连接";

/// 设备码与验证地址（前端展示给用户，user_code 不是凭据）。
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeOAuthStart {
    pub flow_id: String,
    pub verification_url: String,
    pub user_code: Option<String>,
    /// 设备码有效期（秒）。
    pub expires_in: u32,
    /// 建议的查询间隔（秒）；宿主自己按平台要求轮询，前端只按这个节奏查结果。
    pub interval: u32,
}

/// 查询结果：`completed = false` 表示还在等用户授权。
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ForgeOAuthPoll {
    pub completed: bool,
    pub account: Option<ForgeAccountInfo>,
}

fn not_supported() -> ForgeError {
    ForgeError::new(codes::NOT_SUPPORTED, NOT_SUPPORTED_MESSAGE.into())
}

/// 平台对应的设备码 client_id；未开放时 `None`。
pub fn device_client_id(platform: ForgePlatform) -> Option<&'static str> {
    let id = match platform {
        ForgePlatform::Github => constants::GITHUB_DEVICE_CLIENT_ID,
        ForgePlatform::Gitlab => constants::GITLAB_DEVICE_CLIENT_ID,
        ForgePlatform::Gitee => "",
    };
    Some(id).filter(|id| !id.is_empty())
}

/// 平台开放设备码登录的主机：设备码 client_id 属于哪个公开云就只给哪个（自建部署不在内）。
fn device_host(platform: ForgePlatform) -> Option<&'static str> {
    device_client_id(platform)?;
    match platform {
        ForgePlatform::Github => Some(GITHUB_PUBLIC_HOST),
        ForgePlatform::Gitlab | ForgePlatform::Gitee => None,
    }
}

/// 宿主配置里开放了设备码登录的「平台, 主机」，按 [`ForgePlatform`] 顺序；第一项就是终端
/// `forge.oauth.start` 不给 `host` 时的默认值。
pub fn device_targets() -> impl Iterator<Item = (ForgePlatform, &'static str)> {
    [
        ForgePlatform::Github,
        ForgePlatform::Gitlab,
        ForgePlatform::Gitee,
    ]
    .into_iter()
    .filter_map(|platform| device_host(platform).map(|host| (platform, host)))
}

/// 只给了主机（终端 `/forge-login <host>`）：找开放了设备码登录的那家；没有就 `FORGE_NOT_SUPPORTED`。
pub fn device_platform_for(host: &str) -> ForgeResult<ForgePlatform> {
    let host = normalize_host(host, false)?;
    device_targets()
        .find(|(_, candidate)| *candidate == host)
        .map(|(platform, _)| platform)
        .ok_or_else(not_supported)
}

fn oauth_base(store: &AccountStore) -> &str {
    store
        .oauth_base_override
        .as_deref()
        .unwrap_or(constants::GITHUB_OAUTH_BASE)
}

fn clamp(secs: u64) -> u32 {
    u32::try_from(secs).unwrap_or(u32::MAX)
}

/// 开始设备码登录。
pub async fn start(
    store: &AccountStore,
    platform: ForgePlatform,
    host: &str,
) -> ForgeResult<ForgeOAuthStart> {
    let client_id = device_client_id(platform).ok_or_else(not_supported)?;
    // client_id 属于哪个公开云就只给哪个（目前只有 github.com），不能拿去 GitHub Enterprise Server。
    if device_host(platform) != Some(normalize_host(host, false)?.as_str()) {
        return Err(not_supported());
    }
    let started = device::begin(
        oauth_base(store),
        client_id,
        constants::GITHUB_DEVICE_SCOPE,
        &store.user_scope,
    )
    .await?;
    Ok(ForgeOAuthStart {
        flow_id: started.flow_id,
        verification_url: started.verification_uri,
        user_code: Some(started.user_code),
        expires_in: clamp(started.expires_in),
        interval: clamp(started.interval),
    })
}

/// 查询结果；完成时校验令牌并返回待保存的账号与槽位内容（调用方在账号写锁下 `save_secret`）。
pub async fn poll(
    store: &AccountStore,
    flow_id: &str,
) -> ForgeResult<Option<(ForgeAccountInfo, SlotSecret)>> {
    finish(store, flow_id, false).await
}

/// 仅测试：`store.api_base_override` 指向本机明文 http 的 mock 时用这个入口校验身份。
/// 生产入口 [`poll`] 固定不放行明文 http（github.com 只走 https）。
#[cfg(test)]
pub(crate) async fn poll_allowing_mock_http(
    store: &AccountStore,
    flow_id: &str,
) -> ForgeResult<Option<(ForgeAccountInfo, SlotSecret)>> {
    finish(store, flow_id, true).await
}

async fn finish(
    store: &AccountStore,
    flow_id: &str,
    allow_insecure_http: bool,
) -> ForgeResult<Option<(ForgeAccountInfo, SlotSecret)>> {
    let Some((grant, client_id)) = device::take(flow_id, &store.user_scope)? else {
        return Ok(None);
    };
    let input = AccountAddInput {
        platform: ForgePlatform::Github,
        host: GITHUB_PUBLIC_HOST,
        token: &grant.access_token,
        allow_insecure_http,
    };
    let account = verify_account(store, &input, ForgeAccountOrigin::DeviceFlow).await?;
    let slot = refresh::slot_from_grant(&grant, &client_id, refresh::now_secs());
    Ok(Some((account, slot)))
}

/// 取消登录；不存在时幂等。
pub fn cancel(store: &AccountStore, flow_id: &str) {
    device::cancel(flow_id, &store.user_scope);
}
