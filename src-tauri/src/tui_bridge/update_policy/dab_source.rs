//! 团队版的更新策略来源：问 DAB 的公开接口（地址取终端登录同一张内置服务器表），再按通道调
//! `/artifact`（[`super::lookup`]）。StablEdge Me 没有 DAB，走 [`super::static_source`]，分派在 [`super::source`]。

use std::time::Duration;

use chrono::Utc;
use serde_json::Value;

use super::lookup::{self, Fetched, Lookup};
use super::{channel, default_download_page, platform};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// 查不到时的原因（只进日志）。
const NO_SERVER: &str = "no reachable server";

/// 宿主版本取编译期的 crate 版本：与 `tauri.conf.json` 的 `version` 同一个数（`hello` 的
/// `app_version` 也是它），不再经应用句柄的 `package_info` 取。
pub(super) async fn fetch() -> Result<Fetched, String> {
    let base = super::super::account_gate::agent_backend_url()
        .await
        .ok_or(NO_SERVER)?;
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| e.without_url().to_string())?;
    let client = &client;
    let get = move |path: &'static str, query: platform::Query| {
        get_json(client, format!("{base}{path}"), query)
    };
    let target = platform::local_target();
    let lookup = Lookup {
        channel: channel::requested(),
        query: platform::query(env!("CARGO_PKG_VERSION")),
        target: &target,
        installer_kind: channel::terminal_installer_kind(),
        fallback_page: default_download_page(),
        now: Utc::now(),
    };
    lookup::resolve(get, lookup).await
}

/// GET 一个公开接口，取 JSON；非 2xx 算失败。错误里不带地址（签名地址不进日志）。
async fn get_json(
    client: &reqwest::Client,
    url: String,
    query: platform::Query,
) -> Result<Value, String> {
    let response = client
        .get(url)
        .query(&query)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    response
        .json()
        .await
        .map_err(|e| e.without_url().to_string())
}
